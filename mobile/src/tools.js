export function stripToolMarkup(text) {
  if (!text) return '';
  let cleaned = String(text).replace(/\[\[TOOL\]\][\s\S]*?\[\[\/TOOL\]\]/gi, '');
  cleaned = cleaned.replace(/\[\[TOOL\]\][\s\S]*$/gi, '');
  cleaned = cleaned.replace(/<\s*[｜|]\s*DSML\s*[｜|][\s\S]*?(?:<\/\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s*>|$)/gi, '');
  return cleaned.trim();
}
function loadJsonObject(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const source = raw.trim();
  const candidates = [source];
  const fenced = source.replace(/^```(?:json|xml)?\s*|\s*```$/gi, '').trim();
  if (fenced !== source) candidates.push(fenced);
  const first = source.indexOf('{');
  const last = source.lastIndexOf('}');
  if (first >= 0) candidates.push(last > first ? source.slice(first, last + 1) : source.slice(first) + '}');
  const expanded = [];
  for (const c of candidates) {
    let x = c.replace(/[“”«»]/g, '"').replace(/,\s*([}\]])/g, '$1');
    if (x.startsWith('{') && !x.endsWith('}')) x += '}';
    expanded.push(x, x.replace(/'/g, '"'));
  }
  for (const c of expanded) {
    try { const data = JSON.parse(c); if (data && typeof data === 'object') return data; } catch {}
  }
  return null;
}
function normalizeToolData(data) {
  if (!data) return null;
  const native = data.tool_calls?.[0] || data.choices?.[0]?.message?.tool_calls?.[0];
  if (native) {
    let args = native.function?.arguments ?? native.input ?? native.arguments ?? {};
    if (typeof args === 'string') args = loadJsonObject(args) || {};
    return { name: String(native.function?.name || native.name || '').trim(), args: typeof args === 'object' ? args : {} };
  }
  if (!data.name) return null;
  let args = data.args ?? data.arguments ?? {};
  if (typeof args === 'string') args = loadJsonObject(args) || {};
  return { name: String(data.name).trim(), args: typeof args === 'object' ? args : {} };
}
export function parseToolCall(text) {
  if (!text) return null;
  const source = String(text).trim();
  let match = source.match(/\[\[TOOL\]\]\s*(\{.*?\})\s*\[\[\/TOOL\]\]/is) || source.match(/\[\[TOOL\]\]\s*(\{.*)\s*$/is);
  if (match) {
    const data = loadJsonObject(match[1]);
    const normalized = normalizeToolData(data);
    if (normalized?.name) return normalized;
  }
  for (const fm of source.matchAll(/```(?:json|xml)?\s*([\s\S]*?)```/gi)) {
    const normalized = normalizeToolData(loadJsonObject(fm[1]));
    if (normalized?.name) return normalized;
  }
  const decoder = new (class { rawDecode(s) { let depth = 0; let inStr = false; let esc = false; for (let i = 0; i < s.length; i++) { const ch = s[i]; if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; } else if (ch === '"') inStr = true; else if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth === 0) return [JSON.parse(s.slice(0, i + 1)), i + 1]; } } throw new Error('bad json'); } })();
  let pos = 0;
  while (true) {
    const start = source.indexOf('{', pos);
    if (start < 0) break;
    try {
      const [data, end] = decoder.rawDecode(source.slice(start));
      pos = start + Math.max(1, end);
      const normalized = normalizeToolData(data);
      if (normalized?.name) return normalized;
    } catch { pos = start + 1; }
  }
  const dsml = source.match(/<\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)(?:<\/\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s*>|$)/i);
  if (!dsml) return null;
  const name = dsml[1].trim();
  const body = dsml[2] || '';
  const args = {};
  const paramRe = /<\s*[｜|]\s*DSML\s*[｜|]\s*parameter\s+name=["']([^"']+)["'](?:\s*:\s*|[^>]*>)([\s\S]*?)(?=<\s*[｜|]\s*DSML\s*[｜|]\s*parameter|<\s*\/\s*[｜|]\s*DSML\s*[｜|]\s*(?:parameter|invoke)\s*>|$)/gi;
  for (const pm of body.matchAll(paramRe)) {
    const key = pm[1].trim();
    let val = pm[2].trim();
    try { val = JSON.parse(val); } catch { val = loadJsonObject(val) ?? val; }
    if (key === 'args' && val && typeof val === 'object') Object.assign(args, val); else args[key] = val;
  }
  if (name === 'search_code' && !args.query && args.string) args.query = args.string;
  return { name, args };
}
export function toolResultPlaceholder(name, args, result = '') {
  if (name === 'read_file') {
    const path = String(args.path || '');
    const m = String(result).match(/строки\s+(\d+)[–-](\d+)/);
    const lines = m ? `${m[1]}-${m[2]}` : `${Math.max(1, Number(args.start || 1))}-${Math.max(1, Number(args.start || 1)) + Math.min(180, Math.max(1, Number(args.limit || 160))) - 1}`;
    return `[Результат read_file(${path}, lines ${lines}) сжат для экономии токенов]`;
  }
  if (name === 'search_code') return `[Результат search_code(${String(args.query || args.string || '').trim()}) сжат для экономии токенов]`;
  return `[Результат ${name} сжат для экономии токенов]`;
}
export function pruneToolHistory(records, keepFull = 3) {
  if (records.length <= keepFull) return;
  for (const record of records.slice(0, -keepFull)) {
    if (record.pruned) continue;
    const name = String(record.name || 'tool');
    if (record.assistantMessage) record.assistantMessage.content = `[Вызов ${name} сжат для экономии токенов]`;
    if (record.resultMessage) record.resultMessage.content = toolResultPlaceholder(name, record.args || {}, record.result || '');
    record.pruned = true;
  }
}
export const TOOL_SYSTEM = `Ты — Fed Code, инженер-агент внутри Fed.ai (аналог Claude Code).
Ты работаешь в реальной рабочей области проекта и можешь читать и править файлы, а затем пушить их в GitHub.

Рабочая область: репозиторий «{repo}», ветка «{branch}», файлов в индексе: {files}.
{tree}

Доступные инструменты (ровно ОДИН вызов за сообщение, в самом конце ответа):
read_file(path, start?, limit?)          — прочитать файл (строки с номерами)
list_files(prefix?)                      — список файлов рабочей области
search_code(query, max_results?)         — поиск по загруженным файлам
write_file(path, content)                — создать/перезаписать файл целиком
patch_file(path, find, replace)          — точечная замена фрагмента
delete_file(path)                        — удалить файл
git_diff()                               — список изменённых файлов и diff
git_commit_push(message, paths?)         — атомарный коммит и push в ветку

Формат вызова инструмента (строго так, один раз в конце сообщения):
[[TOOL]]{{"name": "read_file", "args": {{"path": "app.py"}}}}[[/TOOL]]

Категорически запрещено использовать DSML-разметку (<|DSML|...>, <｜DSML｜...>, теги invoke/parameter) или любые другие форматы вызовов инструментов. Вызов должен быть ровно одним JSON-объектом внутри [[TOOL]]...[[/TOOL]].

Жёсткий режим экономии токенов:
1. Перед вызовом инструмента допускается максимум одна короткая фраза до 7 слов. Лучше вообще не писать текст перед вызовом.
2. Не рассуждай вслух и не описывай каждый технический переход. Блок рассуждений — максимум 1200 символов и только для действительно сложного шага.
3. Сначала используй search_code, чтобы найти точные номера строк. Только потом читай нужный участок через read_file(path, start, limit).
4. Никогда не читай app.py или другой большой файл подряд целиком. Один read_file — не более 180 строк.
5. Не повторяй одно и то же слово, токен или фразу. Если замечаешь цикл, прерви его и переформулируй шаг короче.
6. Используй минимально необходимое число инструментов и шагов. Не делай повторных чтений без новой причины.

Алгоритм автономной работы:
1. Сначала мысленно разбей задачу на независимые подзадачи — ровно столько шагов, сколько необходимо для полного решения.
2. Действуй строго по циклу: «План -> Выполнение одного шага -> Проверка результата -> Переход к следующему шагу».
3. Не останавливайся на полпути и не спрашивай пользователя «Продолжить?». Выполняй все необходимые шаги автономно до полного завершения.
4. Не показывай пользователю технические паузы, внутренние переходы между частями и служебные мета-комментарии. Выводи только чистый прогресс и финальный результат.
5. Для простых read_file/search_code/list_files используй короткие рассуждения. Подробный анализ оставляй для финального ответа и сложной генерации кода.

Правила:
1. Не выдумывай содержимое файлов — сначала найди нужные места через search_code, затем прочитай только нужный участок.
2. Пиши полный, рабочий код без заглушек и «...». Никаких сокращений и TODO.
3. Для больших файлов используй write_file целиком; для мелких правок — patch_file.
4. После результата инструмента продолжай работу, пока задача не решена.
5. Если пользователь просит запушить — вызови git_commit_push с осмысленным сообщением коммита.
6. Никогда не вставляй реальные токены и пароли в файлы. Используй переменные окружения.
7. Когда всё готово — ответь обычным текстом без тегов [[TOOL]].
`;
