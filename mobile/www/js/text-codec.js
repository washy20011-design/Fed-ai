import { detect } from 'jschardet';

function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Ожидался ArrayBuffer или массив байтов');
}
function utf16Endian(bytes) {
  const pairs = Math.min(4096, Math.floor(bytes.length / 2));
  let even = 0, odd = 0, evenFour = 0, oddFour = 0;
  for (let i = 0; i < pairs; i++) {
    if (bytes[i * 2] === 0) even++;
    if (bytes[i * 2 + 1] === 0) odd++;
    if (bytes[i * 2] === 4) evenFour++;
    if (bytes[i * 2 + 1] === 4) oddFour++;
  }
  if (odd >= 2 && odd / pairs > .3 && even < odd / 3) return 'utf-16le';
  if (even >= 2 && even / pairs > .3 && odd < even / 3) return 'utf-16be';
  // Cyrillic UTF-16 can have no zero bytes at all: the high byte is mostly 0x04.
  if (pairs >= 4 && oddFour / pairs > .65 && evenFour < oddFour / 3) return 'utf-16le';
  if (pairs >= 4 && evenFour / pairs > .65 && oddFour < evenFour / 3) return 'utf-16be';
  return null;
}
function bomEncoding(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) return 'utf-32le';
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff) return 'utf-32be';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}
export function isProbablyBinaryText(input) {
  const bytes = bytesOf(input).subarray(0, 8192);
  if (!bytes.length || bomEncoding(bytes) || utf16Endian(bytes)) return false;
  let controls = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32)) controls++;
  }
  return controls / bytes.length > .12;
}
function clean(text) { return text.replace(/^\uFEFF/, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''); }
function decodeUtf32(bytes, little) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let text = '';
  for (let i = 4; i + 3 < bytes.length; i += 4) {
    const value = view.getUint32(i, little);
    text += value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '\ufffd';
  }
  return text;
}
// Detection without a BOM is necessarily heuristic. Never throws an encoding error.
// A truncated UTF-8 prefix is streamed so its incomplete final codepoint is not misdetected.
export function decodeAnyTextBuffer(input, { truncated = false } = {}) {
  const bytes = bytesOf(input), bom = bomEncoding(bytes), unicode = bom || utf16Endian(bytes);
  if (unicode?.startsWith('utf-32')) return clean(decodeUtf32(bytes, unicode.endsWith('le')));
  if (unicode) {
    try { return clean(new TextDecoder(unicode).decode(bytes, { stream: truncated })); } catch { /* Try supported fallbacks below. */ }
  }
  try { return clean(new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })); }
  catch { /* A legacy encoding or malformed source must not block attachment sending. */ }
  let sample = '';
  for (let i = 0; i < Math.min(bytes.length, 65536); i += 4096) sample += String.fromCharCode(...bytes.subarray(i, Math.min(i + 4096, 65536)));
  let detected;
  try { const result = detect(sample); if (result.confidence >= .01) detected = result.encoding; } catch { /* Offline detector is optional to fallback correctness. */ }
  let high = 0, asciiLetters = 0, run = 0, longestRun = 0;
  for (let i = 0; i < Math.min(bytes.length, 65536); i++) { const byte = bytes[i]; if (byte >= 128) { high++; longestRun = Math.max(longestRun, ++run); } else { run = 0; if ((byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)) asciiLetters++; } }
  const westernHint = high > 0 && longestRun <= 2 && asciiLetters >= high * 2 ? 'windows-1252' : null;
  const candidates = [...new Set([westernHint, detected, 'windows-1251', 'koi8-r', 'iso-8859-1', 'utf-8'].filter(Boolean))];
  for (const encoding of candidates) {
    try { return clean(new TextDecoder(encoding, { fatal: false }).decode(bytes, { stream: truncated })); } catch { /* Android WebView may not implement every legacy label. */ }
  }
  return clean(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}


export function detectTextEncoding(input, { truncated = false } = {}) {
  const bytes = bytesOf(input), unicode = bomEncoding(bytes) || utf16Endian(bytes);
  if (unicode) return unicode;
  try { new TextDecoder('utf-8', { fatal:true }).decode(bytes, { stream:truncated }); return 'utf-8'; } catch { /* Detect legacy text below. */ }
  let sample = '', high = 0, letters = 0, run = 0, longest = 0;
  for (const byte of bytes.subarray(0, 65536)) {
    sample += String.fromCharCode(byte);
    if (byte >= 128) { high++; longest = Math.max(longest, ++run); }
    else { run = 0; if ((byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)) letters++; }
  }
  if (high && longest <= 2 && letters >= high * 2) return 'windows-1252';
  try { const result = detect(sample); if (result.confidence >= .01) { new TextDecoder(result.encoding); return result.encoding; } } catch { /* Bounded fallback. */ }
  return 'windows-1251';
}
