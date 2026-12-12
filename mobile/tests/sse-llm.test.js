const TEST_JPEG='data:image/jpeg;base64,'+Buffer.from([255,216,255,...Array(200).fill(0),255,217]).toString('base64');
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSSE } from '../www/js/sse.js';
import { buildChatPayload, consumeOpenAIStream, normalizeBaseUrl, validatePayload } from '../www/js/llm.js';

const encoder = new TextEncoder();
function stream(bytes, size = 1) {
  let offset = 0;
  return new ReadableStream({ pull(controller) {
    if (offset >= bytes.length) return controller.close();
    controller.enqueue(bytes.slice(offset, offset += size));
  } });
}
async function collect(iterable) { const values = []; for await (const item of iterable) values.push(item); return values; }

test('SSE buffers byte-split UTF-8, CRLF, comments, IDs and multiline data', async () => {
  const source = '\uFEFF: ping\r\nid: sample\r\nevent: custom\r\ndata: {"text":\r\ndata: "Привет 🌍"}\r\n\r\ndata: [DONE]\r\n\r\n';
  for (const size of [1, 2, 3, 7, 512]) {
    const events = await collect(readSSE(stream(encoder.encode(source), size)));
    assert.equal(events.length, 2);
    assert.equal(events[0].event, 'custom');
    assert.equal(events[0].id, 'sample');
    assert.deepEqual(JSON.parse(events[0].data), { text: 'Привет 🌍' });
    assert.equal(events[1].data, '[DONE]');
  }
});
test('SSE handles CR-only lines and an EOF-terminated last event', async () => {
  const events = await collect(readSSE(stream(encoder.encode('data: a\r\rdata: b'), 1)));
  assert.deepEqual(events.map(event => event.data), ['a', 'b']);
});
test('SSE rejects invalid UTF-8 and oversized events', async () => {
  await assert.rejects(collect(readSSE(stream(new Uint8Array([100, 97, 116, 97, 58, 32, 255])))), error => error.code === 'invalid_utf8');
  await assert.rejects(collect(readSSE(stream(encoder.encode('data: ' + 'a'.repeat(100) + '\n\n')),
    { maxEventChars: 64 })), error => error.code === 'event_too_large');
});
test('idle timeout and abort cancel blocked streams without waiting for transport cleanup', async () => {
  let cancelled = false;
  const blocked = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; return new Promise(() => {}); } });
  await assert.rejects(collect(readSSE(blocked, { idleTimeoutMs: 10 })), error => error.code === 'stream_timeout');
  assert.equal(cancelled, true);
  const controller = new AbortController();
  const operation = collect(readSSE(new ReadableStream({ pull() { return new Promise(() => {}); } }), { signal: controller.signal }));
  controller.abort();
  await assert.rejects(operation, error => error.name === 'AbortError');
});
test('OpenAI decoder preserves thinking, text, tools, finish and usage until DONE', async () => {
  const chunks = [
    { choices: [{ index: 0, delta: { reasoning_content: 'Думаю' } }] },
    { choices: [{ index: 0, delta: { content: 'Ответ 🧠' } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
  ];
  const source = chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n';
  const result = await collect(consumeOpenAIStream(new Response(stream(encoder.encode(source)))));
  assert.deepEqual(result.map(event => event.type), ['thinking', 'text', 'tool_calls', 'finish', 'usage', 'done']);
  assert.equal(result[1].text, 'Ответ 🧠');
  assert.equal(result[4].usage.total_tokens, 15);
});
test('EOF is not success without DONE; compatibility must be explicitly requested', async () => {
  const source = 'data: {"choices":[{"delta":{"content":"x"},"finish_reason":"stop"}]}\n\n';
  await assert.rejects(collect(consumeOpenAIStream(new Response(source))), error => error.code === 'stream_truncated');
  const result = await collect(consumeOpenAIStream(new Response(source), { allowFinishWithoutDone: true }));
  assert.equal(result.at(-1).compatibility, 'finish_without_done');
});
test('malformed/provider SSE errors are visible and provider secrets are never echoed', async () => {
  await assert.rejects(collect(consumeOpenAIStream(new Response('data: {bad}\n\n'))), error => error.code === 'invalid_json');
  await assert.rejects(collect(consumeOpenAIStream(new Response('data: {"error":{"code":"rate_limit_exceeded","message":"secret-auth-value"}}\n\n'))), error => error.status === 429 && !error.message.includes('secret-auth-value'));
});
test('multimodal builder includes image in same user message and never mutates history', async () => {
  const messages = [{ role: 'user', content: 'Что на фото?', attachments: [{ kind: 'image', localId: 'p' }] }];
  const before = structuredClone(messages);
  const payload = await buildChatPayload({ model: 'gpt-6-astra', messages, system: 'Be helpful', effort: 'high', maxTokens: 100 }, {
    resolveAttachment: async attachment => {
      assert.equal(attachment.localId, 'p');
      return [{ type: 'image_url', image_url: { url: TEST_JPEG } }];
    }
  });
  assert.equal(payload.messages[1].content[0].text, 'Что на фото?');
  assert.equal(payload.messages[1].content[1].image_url.url, TEST_JPEG);
  assert.equal(payload.reasoning_effort, 'high');
  assert.deepEqual(messages, before);
  assert.ok(validatePayload(payload).includes('data:image/jpeg;base64,'));
});
test('builder rejects non-vision model, missing files, unsupported image URLs and excess context', async () => {
  const request = { model: 'gpt-6-astra', messages: [{ role: 'user', content: '', attachments: [{ kind: 'image', id: 'x' }] }] };
  const resolveAttachment = async () => [{ type: 'image_url', image_url: { url: TEST_JPEG } }];
  await assert.rejects(buildChatPayload({ ...request, vision: false }, { resolveAttachment }), /не поддерживает/);
  await assert.rejects(buildChatPayload(request), /прочитать файл/);
  await assert.rejects(buildChatPayload(request, { resolveAttachment: async () => [{ type: 'image_url', image_url: { url: 'https://external.test/image.jpg' } }] }));
  await assert.rejects(buildChatPayload({ ...request, messages:[{role:'user',content:'file',attachments:[{kind:'text',id:'text'}]}], attachmentTextBudget: 512 }, { resolveAttachment: async () => [{ type: 'text', text: 'x'.repeat(513) }] }), /бюджет/);
});
test('endpoint validation rejects unsafe URLs and normalizes completion suffix', () => {
  assert.equal(normalizeBaseUrl('https://example.test/v1/'), 'https://example.test/v1');
  assert.equal(normalizeBaseUrl('https://example.test/v1/chat/completions/'), 'https://example.test/v1');
  assert.throws(() => validatePayload({ model: 'sk-invalid', messages: [{ role: 'user', content: 'test' }], stream: true }));
  for (const url of ['http://example.test', 'https://secret@example.test/v1', 'https://example.test/v1?key=x', 'https://example.test/v1#x']) {
    assert.throws(() => normalizeBaseUrl(url));
  }
});
