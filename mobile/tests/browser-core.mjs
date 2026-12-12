import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

// Isolated module harness, not a demo application or a substitute main.js.
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('../www', import.meta.url)),
  appType: 'custom',
  logLevel: 'error',
  server: { host: '0.0.0.0', port: 5182, strictPort: true },
  plugins: [{ name: 'core-test-document', configureServer(instance) {
    instance.middlewares.use('/__core_test', (request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Core test harness</title><body></body></html>');
    });
  } }]
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route('https://**/*', route => route.abort());
  await page.goto('http://127.0.0.1:5182/__core_test');
  const result = await page.evaluate(async () => {
    const { FileService, compressImage } = await import('/js/files.js');
    const { SecretVault } = await import('/js/vault.js');
    const { KeyPool } = await import('/js/key-pool.js');
    const { buildChatPayload } = await import('/js/llm.js');
    const { pendingJobs } = await import('/js/db.js');
    const canvas = document.createElement('canvas'); canvas.width = 4000; canvas.height = 2000;
    const context = canvas.getContext('2d'); context.fillStyle = 'coral'; context.fillRect(0, 0, 4000, 2000);
    const source = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const compressed = await compressImage(source);
    const bitmap = await createImageBitmap(compressed.blob);
    const dimensions = { width: bitmap.width, height: bitmap.height, type: compressed.blob.type };
    bitmap.close(); canvas.width = 1; canvas.height = 1;
    const files = new FileService('browser-user', {
      authorize(uid) { if (uid !== 'browser-user') throw Error('wrong owner'); }, getRole: async () => 'user'
    });
    const attachment = await files.import(new File([source], 'camera.png', { type: 'image/png' }));
    const payload = await buildChatPayload({ model: 'gpt-6-astra', messages: [{ role: 'user', content: 'Опиши фото', attachments: [attachment] }] }, { resolveAttachment: files.resolve.bind(files) });
    const vault = new SecretVault('browser-user'); await vault.create('browser-test-master-password');
    const requests = [];
    const pool = new KeyPool(vault, {
      authorize(uid) { if (uid !== 'browser-user') throw Error('wrong owner'); },
      fetchImpl: async (url, init) => {
        requests.push(init.body);
        if (requests.length === 1) return new Response('', { status: 429 });
        const encoded = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Фото работает 🖼️"}}]}\r\n\r\ndata: [DONE]\r\n\r\n');
        let offset = 0;
        const body = new ReadableStream({ pull(controller) {
          if (offset === encoded.length) return controller.close();
          controller.enqueue(encoded.slice(offset, ++offset));
        } });
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
      }
    });
    await pool.save({ id: 'first', key: 'synthetic-first-key', baseUrl: 'https://fixture.test/v1' });
    await pool.save({ id: 'second', key: 'synthetic-second-key', baseUrl: 'https://fixture.test/v1' });
    let text = '', done = false;
    for await (const event of pool.stream(payload)) {
      if (event.type === 'text') text += event.text;
      if (event.type === 'done') done = true;
    }
    const envelope = await vault.exportEncrypted(), listing = await pool.list();
    const outbox = await pendingJobs('browser-user');
    const summary = {
      dimensions, text, done, requests: requests.length, identicalBody: requests[0] === requests[1],
      photoIncluded: JSON.parse(requests[0]).messages[0].content[1].image_url.url.startsWith('data:image/jpeg;base64,'),
      cloudHasBinary: JSON.stringify(outbox).includes('data:image/'),
      cloudMetadataBytes: new TextEncoder().encode(JSON.stringify(outbox[0].data)).byteLength,
      storedPlaintext: JSON.stringify(envelope).includes('synthetic-first-key'),
      firstCooldown: listing[0].status
    };
    pool.dispose(); vault.lock();
    return summary;
  });
  const documents = await page.evaluate(async () => {
    const { createArchive, extractDocument, archiveEntries, readArchiveSelection } = await import('/js/documents.js');
    const docx = await createArchive([{ path: 'word/document.xml', text: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX работает</w:t></w:r></w:p></w:body></w:document>' }]);
    const docxText = await extractDocument(docx, 'sample.docx');
    const xlsx = await createArchive([{ path: 'xl/sharedStrings.xml', text: '<sst><si><t>XLSX value</t></si></sst>' }, { path: 'xl/worksheets/sheet1.xml', text: '<worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>' }]);
    const xlsxText = await extractDocument(xlsx, 'sample.xlsx');
    const zip = await createArchive([{ path: 'src/app.js', text: 'export const answer = 42;' }, { path: '.env', text: 'EXPLICIT_ENV_ATTACHMENT' }]);
    const inventory = await archiveEntries(zip), selected = await readArchiveSelection(zip, ['src/app.js']);
    const stream = 'BT /F1 12 Tf 30 50 Td (HELLO_PDF) Tj ET';
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'];
    let pdf = '%PDF-1.4\n'; const offsets = [0];
    objects.forEach((object, index) => { offsets.push(pdf.length); pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
    const crossref = pdf.length; pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + crossref + '\n%%EOF';
    const pdfText = await extractDocument(new Blob([pdf], { type: 'application/pdf' }), 'sample.pdf');
    return { docxText, xlsxText, pdfText, paths: inventory.map(entry => entry.path), selected };
  });
  assert.match(documents.docxText, /DOCX работает/); assert.match(documents.xlsxText, /XLSX value/); assert.match(documents.pdfText, /HELLO_PDF/);
  assert.deepEqual(documents.paths, ['src/app.js', '.env']); assert.match(documents.selected, /answer = 42/);
  console.log('Browser PDF, DOCX, XLSX and bounded ZIP extraction passed.');
  assert.deepEqual(result.dimensions, { width: 2048, height: 1024, type: 'image/jpeg' });
  assert.equal(result.text, 'Фото работает 🖼️'); assert.equal(result.done, true);
  assert.equal(result.requests, 2); assert.equal(result.identicalBody, true);
  assert.equal(result.photoIncluded, true); assert.equal(result.cloudHasBinary, false);
  assert.ok(result.cloudMetadataBytes < 50 * 1024); assert.equal(result.storedPlaintext, false);
  assert.equal(result.firstCooldown, 'active'); // 0.6.9+: successful same-key retry clears its transient status.
  console.log('Real Chromium core integration passed:', JSON.stringify(result));
} finally {
  await browser?.close();
  await server.close();
}
