import { fitAttachmentText } from './attachment-budget.js';
import { decodeAnyTextBuffer, isProbablyBinaryText } from './text-codec.js';
import { knownTextFile, BINARY_EXTENSION } from './attachment-formats.js';
import { throwIfAborted } from './sse.js';
import { ZipReader, BlobReader, ZipWriter, BlobWriter, TextReader, configure } from '@zip.js/zip.js/index-native.js';
import { ZipCompressionStream, ZipDecompressionStream } from './zip-codec.js';
configure({ useWebWorkers: false, useCompressionStream: true, chunkSize: 16384, CompressionStream: ZipCompressionStream, DecompressionStream: ZipDecompressionStream });
const MiB = 1024 * 1024;
class BoundedBlobReader extends BlobReader {
  readUint8Array(index, length) {
    if (!Number.isSafeInteger(length) || length < 0 || length > 4 * MiB) throw new Error('Слишком большой индекс архива (лимит 4 МиБ); разделите архив');
    return super.readUint8Array(index, length);
  }
}
export function safePath(path) {
  const parts = String(path).replaceAll('\\', '/').split('/');
  if (parts.some(part => ['..','__proto__','constructor','prototype'].includes(part) || /[\u0000-\u001f]/.test(part)) || parts[0] === '' || /^[A-Za-z]:/.test(path)) throw new Error('Опасный путь в архиве');
  return parts.filter(part => part && part !== '.').join('/');
}
export function ignoredPath(path) { return /(^|\/)(__MACOSX|\.DS_Store|node_modules|\.git|__pycache__|\.gradle|\.venv|vendor|build|dist|\.next)(\/|$)/i.test(path)||/(^|\/)(package-lock\.json|yarn\.lock)$|\.min\.(js|css)$/i.test(path); }
async function boundedText(entry, maxBytes = 2 * MiB) {
  if (entry.encrypted || entry.directory || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize > maxBytes) throw new Error('Запись архива зашифрована или слишком велика');
  const chunks = []; let bytes = 0;
  await entry.getData(new WritableStream({ write(chunk) { bytes += chunk.length; if (bytes > maxBytes) throw new Error('Превышен лимит распаковки'); chunks.push(chunk); } }), { checkSignature: true });
  const joined = new Uint8Array(bytes); let offset = 0; for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  if (isProbablyBinaryText(joined)) throw new Error('Бинарная запись архива пропущена');
  return decodeAnyTextBuffer(joined);
}
export async function archiveEntries(blob) {
  const reader = new ZipReader(new BoundedBlobReader(blob)); const entries = []; let count = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > 10000) throw new Error('В ZIP более 10000 записей');
      const path = safePath(entry.filename); if (entry.directory || ignoredPath(path)) continue;
      entries.push({ path, size: entry.uncompressedSize, encrypted: entry.encrypted });
    }
    return entries;
  } finally { await reader.close(); }
}
function archiveTextWindow(sources, maxChars) {
  let remaining = maxChars, shownChars = 0;
  const totalChars = sources.reduce((count, source) => count + source.text.length, 0);
  let text = sources.map(source => {
    const fit = fitAttachmentText(source.text, remaining);
    remaining -= fit.shownChars; shownChars += fit.shownChars;
    return '\n=== Файл: ' + source.path + ' ===\n' + source.text.slice(0,fit.shownChars) + '\n';
  }).join('');
  if (shownChars < totalChars) text += `\n[Показано ${shownChars.toLocaleString('ru-RU')} из ${totalChars.toLocaleString('ru-RU')} символов; осталось ${(totalChars-shownChars).toLocaleString('ru-RU')} символов]`;
  return { text, shownChars, totalChars, truncated:shownChars < totalChars };
}
export async function readArchiveSelection(blob, selected, maxChars = 600000, { details = false } = {}) {
  if (!Array.isArray(selected) || selected.length > 100) throw new Error('Выберите до 100 исходников');
  const wanted = new Set(selected.map(safePath)), reader = new ZipReader(new BoundedBlobReader(blob)), sources = [];
  let bytes = 0, count = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > 10000) throw new Error('В ZIP более 10000 записей');
      const path = safePath(entry.filename); if (!wanted.has(path) || ignoredPath(path)) continue;
      const source = await boundedText(entry); bytes += new TextEncoder().encode(source).length;
      if (bytes > 16 * MiB) throw new Error('Выбранные исходники превышают 16 МиБ');
      sources.push({ path, text:source }); wanted.delete(path);
    }
    if (wanted.size) throw new Error('Выбранный файл не найден в архиве');
    const result = archiveTextWindow(sources,maxChars);
    return details ? result : result.text;
  } finally { await reader.close(); }
}
function xml(text) { if(/<!ENTITY|<!DOCTYPE[^>]*(?:SYSTEM|PUBLIC)/i.test(text))throw new Error('Внешние XML-сущности не допускаются'); const doc = new DOMParser().parseFromString(text, 'application/xml'); if (doc.querySelector('parsererror')) throw new Error('Повреждён XML документа'); return doc; }
async function extractBasicDocument(blob, name, maxChars = 40000) {
  if (blob.size > 20 * MiB) throw new Error('Для разбора документа допустимо до 20 МиБ');
  let text = '';
  if (/\.pdf$/i.test(name) || blob.type === 'application/pdf') {
    if (!Promise.withResolvers) Promise.withResolvers = function () { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
    const pdf = await import('pdfjs-dist/build/pdf.mjs');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url'); pdf.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false, disableFontFace: true, useSystemFonts: true });
    try { const document = await task.promise; for (let page = 1; page <= Math.min(100, document.numPages) && text.length <= maxChars; page++) { const content = await (await document.getPage(page)).getTextContent(); text += content.items.map(item => item.str || '').join(' ') + '\n'; } if (document.numPages > 100) text += '\n[Разбор PDF ограничен первыми 100 страницами]'; }
    finally { await task.destroy(); }
  } else if (/\.(docx|xlsx)$/i.test(name)) {
    const reader = new ZipReader(new BoundedBlobReader(blob)); const selected = new Map();
    try {
      let count = 0;
      for await (const entry of reader.getEntriesGenerator()) {
        if (++count > 10000) throw new Error('Слишком сложный Office-документ');
        if (/^(word\/document\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml)$/.test(entry.filename)) selected.set(entry.filename, entry);
      }
      let shared = [];
      if (selected.has('xl/sharedStrings.xml')) shared = [...xml(await boundedText(selected.get('xl/sharedStrings.xml'))).getElementsByTagName('si')].map(item => item.textContent);
      for (const [path, entry] of selected) {
        if (path === 'xl/sharedStrings.xml') continue;
        const document = xml(await boundedText(entry));
        if (path.startsWith('word/')) text += [...document.getElementsByTagName('w:p')].map(item => item.textContent).join('\n');
        else text += path + '\n' + [...document.getElementsByTagName('row')].map(row => [...row.getElementsByTagName('c')].map(cell => { const value = cell.getElementsByTagName('v')[0]?.textContent || cell.textContent; return cell.getAttribute('t') === 's' ? shared[Number(value)] || '' : value; }).join('\t')).join('\n');
        if (text.length > maxChars) break;
      }
    } finally { await reader.close(); }
  } else throw new Error('Для этого формата извлечение не поддерживается');
  if (!text.trim()) throw new Error('Текст не найден. Для сканов нужен OCR, он не выполнялся');
  return fitAttachmentText(text, maxChars).text;
}

export async function readArchiveSources(blob, selected) {
  if (!Array.isArray(selected) || selected.length > 100) throw new Error('Выберите до 100 файлов');
  const wanted = new Set(selected.map(safePath)), reader = new ZipReader(new BoundedBlobReader(blob)), sources = []; let bytes = 0, count = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > 10000) throw new Error('Более 10000 записей в ZIP');
      const path = safePath(entry.filename); if (!wanted.has(path) || ignoredPath(path)) continue;
      const text = await boundedText(entry, 1024 ** 2); bytes += new TextEncoder().encode(text).length;
      if (bytes > 16 * 1024 ** 2) throw new Error('Извлекаемые исходники больше 16 МиБ');
      sources.push({ path, text }); wanted.delete(path);
    }
    if (wanted.size) throw new Error('Некоторые файлы не найдены'); return sources;
  } finally { await reader.close(); }
}

export async function createArchive(sources) {
  if (!Array.isArray(sources) || sources.length > 1000) throw new Error('Экспорт ограничен 1000 исходниками');
  const writer = new ZipWriter(new BlobWriter('application/zip')); let bytes = 0;
  try {
    for (const source of sources) { const path = safePath(source.path); if (ignoredPath(path)) continue; bytes += new TextEncoder().encode(source.text).length; if (bytes > 16 * 1024 ** 2) throw new Error('Экспорт исходников ограничен 16 МиБ'); await writer.add(path, new TextReader(source.text)); }
    return await writer.close();
  } catch (error) { await writer.close().catch(() => {}); throw error; }
}

export async function extractArchive(blob, { maxChars = 200000, signal, book = false } = {}) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 0 || maxChars > 1024 * 1024) throw new Error('Неверный лимит архива');
  if (blob.size > 1024 * MiB) throw new Error('Для распаковки допустим архив до 1 ГБ');
  const reader = new ZipReader(new BoundedBlobReader(blob)), sources = [];
  let text = '', expanded = 0, entries = 0, skippedFiles = 0, truncated = false;
  const omitted = []; let omittedChars = 0;
  const tocBudget = Math.min(12000, Math.floor(maxChars / 5)), contentBudget = maxChars - tocBudget;
  function omit(path) { if (omittedChars < tocBudget - 160) { const line = String(path).slice(0, 512); omitted.push(line); omittedChars += line.length + 1; } }
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      throwIfAborted(signal);
      if (++entries > 10000) throw new Error('В архиве более 10000 записей');
      let path;
      try { path = safePath(entry.filename); } catch { skippedFiles++; continue; }
      if (!path || entry.directory || ignoredPath(path) || BINARY_EXTENSION.test(path) || entry.encrypted || sources.length >= 500) { skippedFiles++; omit(path); continue; }
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize > 2 * MiB || expanded + entry.uncompressedSize > 16 * MiB || (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 1000)) { skippedFiles++; truncated = true; omit(path); continue; }

      let source;
      try { source = await boundedText(entry); } catch { skippedFiles++; continue; }
      expanded += new TextEncoder().encode(source).length;
      if (source.includes('\0') || /[\u0001-\u0008\u000e-\u001f]/.test(source.slice(0, 8192))) { skippedFiles++; continue; }
      if (/\.ipynb$/i.test(path)) { try { source=notebookText(source); } catch { skippedFiles++;continue; } }
      if (book && /\.(x?html?|xml)$/i.test(path)) {
        try { source = plainXml(source); } catch { skippedFiles++; continue; }
      }
      const header = '\n=== Файл: ' + path + ' ===\n', available = source.length;
      if (available <= 0) { skippedFiles++; truncated = true; continue; }
      let excerpt = source.slice(0, available);
      if (/[\uD800-\uDBFF]$/.test(excerpt)) excerpt = excerpt.slice(0, -1);
      if (excerpt.length < source.length) truncated = true;
      sources.push({ path, text: excerpt }); text += header + excerpt + '\n';
    }
  } finally { await reader.close(); }
  if (!sources.length) throw new Error('В архиве не найдено доступных текстовых исходников; бинарные, опасные и зашифрованные записи пропущены');
  const window = archiveTextWindow(sources,maxChars);
  text = window.text;
  if (omitted.length) text += '\n=== Записи, исключённые защитными правилами ===\n' + omitted.join('\n');
  if (truncated) text += '\n[Достигнут защитный лимит распаковки; счётчик относится к извлечённому тексту, не к непрочитанным записям.]';
  return { text, sources:sources.map(source => ({ ...source, text:source.text.slice(0,Math.min(300000,maxChars)) })), extractedFiles:sources.length, skippedFiles, truncated:truncated || window.truncated, totalChars:window.totalChars, shownChars:window.shownChars };

}
function plainXml(source) {
  if (/<!ENTITY|<!DOCTYPE[^>]*(?:SYSTEM|PUBLIC)/i.test(source)) throw new Error('Внешние XML-сущности не допускаются');
  const document = xml(source.replace(/<!DOCTYPE[^>]*>/gi, ''));
  for (const node of document.querySelectorAll('script,style,binary')) node.remove();
  return document.documentElement.textContent.replace(/\r/g, '').trim();
}
export function notebookText(source) {
  const notebook = JSON.parse(source);
  if (!Array.isArray(notebook.cells)) throw new Error('Нет ячеек Jupyter Notebook');
  return notebook.cells.slice(0, 5000).filter(cell => ['code','markdown','raw'].includes(cell.cell_type)).map((cell,index) => '=== Ячейка ' + (index + 1) + ': ' + cell.cell_type + ' ===\n' + (Array.isArray(cell.source) ? cell.source.join('') : String(cell.source || ''))).join('\n\n');
}
export function rtfText(source) {
  let out = '', skip = false, uc = 1, fallback = 0; const stack = [];
  const codepage = /\\ansicpg(\d+)/.exec(source)?.[1] || '1252';
  let decoder; try { decoder = new TextDecoder('windows-' + codepage); } catch { decoder = new TextDecoder('windows-1252'); }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') { stack.push({skip,uc}); continue; }
    if (ch === '}') { const previous = stack.pop(); if (previous) ({skip,uc} = previous); continue; }
    if (ch !== '\\') { if (fallback) fallback--; else if (!skip && ch !== '\r' && ch !== '\n') out += ch; continue; }
    const next = source[++i];
    if (next === '*') { skip = true; continue; }
    if (next === "'") { const hex = source.slice(i + 1, i + 3); if (!skip && /^[a-f0-9]{2}$/i.test(hex)) { if (fallback) fallback--; else out += decoder.decode(Uint8Array.of(parseInt(hex,16))); } i += 2; continue; }
    if ('{}\\'.includes(next || ' ')) { if (!skip) out += next; continue; }
    const control = /^([a-z]+)(-?\d+)? ?/i.exec(source.slice(i));
    if (!control) continue;
    i += control[0].length - 1; const word = control[1], value = Number(control[2]);
    if (['fonttbl','colortbl','stylesheet','info','pict','object','header','footer','fldinst'].includes(word)) skip = true;
    if (word === 'uc') uc = Math.max(0, Math.min(16, value));
    else if (!skip && word === 'u') { out += String.fromCharCode(value < 0 ? value + 65536 : value); fallback = uc; }
    else if (!skip && ['par','line','row'].includes(word)) out += '\n';
    else if (!skip && ['tab','cell'].includes(word)) out += '\t';
    if (word === 'bin' && Number.isFinite(value) && value > 0) i += value;
  }
  return out.trim();
}
async function legacyWord(blob, maxChars) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (new TextDecoder().decode(bytes.slice(0,16)).startsWith('{\\rtf')) return rtfText(decodeAnyTextBuffer(bytes));
  const cfb = await import('cfb'), container = cfb.read(bytes, { type: 'array' });
  const find = name => container.FileIndex.find(item => item.name === name)?.content;
  const word = find('WordDocument');
  if (!word || word.length < 154) throw new Error('Не найден поток WordDocument (.doc Word97–2003)');
  const w = new Uint8Array(word), view = new DataView(w.buffer,w.byteOffset,w.byteLength), flags = view.getUint16(10,true);
  if (flags & 0x100) throw new Error('Зашифрованные DOC не поддерживаются');
  const table = find(flags & 0x200 ? '1Table' : '0Table');
  if (!table) throw new Error('В DOC отсутствует таблица текста');
  let offset = 32, count = view.getUint16(offset,true); offset += 2 + count * 2;
  if (offset + 2 > w.length) throw new Error('Повреждён DOC');
  count = view.getUint16(offset,true); offset += 2 + count * 4;
  if (offset + 2 + 34 * 8 > w.length) throw new Error('Неподдерживаемая старая версия DOC');
  offset += 2; const start = view.getUint32(offset + 33 * 8,true), length = view.getUint32(offset + 33 * 8 + 4,true);
  const t = new Uint8Array(table); if (start + length > t.length) throw new Error('Повреждён CLX DOC');
  let at = start, text = '';
  while (at < start + length && t[at] === 1) { if (at + 3 > t.length) throw new Error('Повреждён DOC'); at += 3 + t[at+1] + (t[at+2]<<8); }
  if (t[at] !== 2 || at + 5 > t.length) throw new Error('В DOC нет таблицы фрагментов');
  const tv = new DataView(t.buffer,t.byteOffset,t.byteLength), size = tv.getUint32(at+1,true), base = at+5, pieces = (size-4)/12;
  if (!Number.isInteger(pieces) || pieces < 0 || pieces > 100000 || base + size > t.length) throw new Error('Повреждён размер DOC');
  const cp = (view.getUint16(6,true)&0x3ff) === 0x19 ? 'windows-1251' : 'windows-1252';
  for (let i = 0; i < pieces && text.length <= maxChars; i++) {
    const chars = tv.getUint32(base+(i+1)*4,true)-tv.getUint32(base+i*4,true), fc = tv.getUint32(base+4*(pieces+1)+i*8+2,true), compressed = !!(fc & 0x40000000), pos = (fc&0x3fffffff)/(compressed?2:1), end = pos+chars*(compressed?1:2);
    if (!Number.isInteger(pos) || end > w.length || chars < 0) throw new Error('Неверный фрагмент DOC');
    text += new TextDecoder(compressed?cp:'utf-16le').decode(w.subarray(pos,Math.min(end,pos+(maxChars-text.length+1)*(compressed?1:2))));
  }
  return text.replace(/[\r\u0007\u000b\u000c]/g,'\n').replace(/[\u0000-\u0006\u0008\u000e-\u001f]/g,'');
}
export async function extractDocument(blob, name, maxChars = 40000) {
  if (blob.size > 20 * MiB) throw new Error('Для разбора документа допустимо до 20 МиБ');
  if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > MiB) throw new Error('Неверный бюджет документа');
  let text = '';
  if (/\.(pdf|docx|xlsx)$/i.test(name)) return extractBasicDocument(blob,name,maxChars);
  if (/\.doc$/i.test(name)) text = await legacyWord(blob,maxChars);
  else if (/\.xls$/i.test(name)) {
    const xlsx = await import('@e965/xlsx');
    const data = new Uint8Array(await blob.arrayBuffer());
    const book = xlsx.read(data,{type:'array',sheetRows:1000,cellFormula:false,cellHTML:false,bookVBA:false});
    for (const sheetName of book.SheetNames.slice(0,30)) {
      const sheet = book.Sheets[sheetName];
      if (sheet['!ref']) { const range=xlsx.utils.decode_range(sheet['!ref']); range.e.r=Math.min(range.e.r,999);range.e.c=Math.min(range.e.c,99);sheet['!ref']=xlsx.utils.encode_range(range); }
      text += '\n=== Лист: '+sheetName+' ===\n'+xlsx.utils.sheet_to_csv(sheet,{FS:'\t'});
      if(text.length>maxChars)break;
    }
  } else if (/\.(odt|ods)$/i.test(name)) {
    const reader = new ZipReader(new BoundedBlobReader(blob)); let entries = 0;
    try { for await (const entry of reader.getEntriesGenerator()) {
      if (++entries>10000)throw new Error('Слишком сложный ODF');
      if(entry.filename!=='content.xml')continue;
      const document=xml(await boundedText(entry,4*MiB));
      const tag=/\.ods$/i.test(name)?'table-row':'p';
      for(const row of document.getElementsByTagNameNS('*',tag)){
        if(tag==='table-row'){const cells=[];for(const cell of row.children){if(!['table-cell','covered-table-cell'].includes(cell.localName))continue;const repeated=Math.min(100,Math.max(1,Number(cell.getAttribute('table:number-columns-repeated'))||1));for(let i=0;i<repeated&&cells.length<100;i++)cells.push(cell.textContent);}text+=cells.join('\t')+'\n';}
        else text+=row.textContent+'\n';if(text.length>maxChars)break;}break;
    }} finally {await reader.close();}
  } else if (/\.rtf$/i.test(name)) text=rtfText(decodeAnyTextBuffer(await blob.arrayBuffer()));
  else if (/\.wasm$/i.test(name)) {
    const data=new Uint8Array(await blob.arrayBuffer());if(data.length<8||data[0]!==0||data[1]!==97||data[2]!==115||data[3]!==109)throw new Error('Неверный WASM');
    text='WebAssembly: '+data.length+' байт; version '+new DataView(data.buffer).getUint32(4,true)+'\n';let at=8,count=0;
    while(at<data.length&&count++<2048){const id=data[at++];let size=0,shift=0,byte;do{if(at>=data.length||shift>28)throw new Error('Повреждён WASM');byte=data[at++];size+=(byte&127)*2**shift;shift+=7;}while(byte&128);if(at+size>data.length)throw new Error('Неверный размер WASM');text+='Секция '+id+': '+size+' байт\n';at+=size;}
    text+='Метаданные; код WASM не выполнялся.';
  } else throw new Error('Нет парсера документа');
  if(!text.trim())throw new Error('Текст документа не найден; OCR не выполняется');
  return fitAttachmentText(text, maxChars).text;
}
