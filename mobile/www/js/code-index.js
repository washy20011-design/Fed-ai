import { openDB } from 'idb';
import { decodeAnyTextBuffer, detectTextEncoding, isProbablyBinaryText } from './text-codec.js';
import { safePath, ignoredPath } from './documents.js';
import { BINARY_EXTENSION } from './attachment-formats.js';
import { throwIfAborted } from './sse.js';
import { ZipReader, BlobReader } from '@zip.js/zip.js/index-native.js';

export const CODE_LIMITS = Object.freeze({ lines:1000000, bytes:50 * 1024 ** 2, chunkChars:65536, entries:10000 });
let opening;
class CodeBlobReader extends BlobReader { readUint8Array(index,length){if(!Number.isSafeInteger(length)||length<0||length>4*1024**2)throw new Error('Индекс ZIP требует слишком большой буфер; разделите архив');return super.readUint8Array(index,length);} }
const database = () => opening ||= openDB('klee-code-index-v1',1,{upgrade(db){db.createObjectStore('manifests',{keyPath:['uid','id']});db.createObjectStore('chunks',{keyPath:['uid','id','seq']});}});
function owner(uid,id) { if (!uid || !id || [uid,id].some(value=>typeof value!=='string'||value.includes('/')||value.length>1024)) throw new Error('Некорректный владелец индекса'); }
export async function getCodeIndex(uid,id) { owner(uid,id); return (await database()).get('manifests',[uid,id]); }
export async function deleteCodeIndex(uid,id) {
  owner(uid,id);const db=await database(),tx=db.transaction(['manifests','chunks'],'readwrite');await tx.objectStore('manifests').delete([uid,id]);
  await tx.objectStore('chunks').delete(IDBKeyRange.bound([uid,id,0],[uid,id,Number.MAX_SAFE_INTEGER]));await tx.done;
}
export function symbolAt(text,line) {
  const rules=[['class',/\b(?:class|interface|struct|enum|trait)\s+([\w$]+)/],['function',/\b(?:async\s+)?(?:def|function|func|fn)\s+([\w$]+)/],['function',/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|[\w$]+\s*=>)/],['function',/^\s*(?:(?:public|private|protected|static|async|override|final|export|default)\s+)*(?:[\w<>\[\],?]+\s+)?(?!if\b|for\b|while\b|switch\b|catch\b)([\w$]+)\s*\([^;]*\)\s*(?:\{|=>)/],['import',/^\s*(?:import\b|from\b|require\(|#include\b|use\b)/],['route',/(?:@\w+\.(?:get|post|put|patch|delete|route)|\b(?:app|router)\.(?:get|post|put|patch|delete|route))\s*\(/]];
  return rules.flatMap(([kind,regex])=>{const match=text.match(regex);return match?[{kind,name:match[1]||text.trim().slice(0,200),line}]:[];});
}
// All output chunks and symbols are persisted incrementally, never joined into a project-sized string.
export async function indexCodeBlob(uid,id,blob,name,{signal,onProgress,force=false}={}) {
  owner(uid,id);const cached=await getCodeIndex(uid,id);if(!force&&cached?.complete&&cached.size===blob.size)return cached;
  await deleteCodeIndex(uid,id);
  const db=await database(),manifest={uid,id,name,size:blob.size,complete:false,files:[],skipped:[],totalLines:0,totalChars:0,totalBytes:0,chunks:0,symbols:0,version:1};
  let pending='',pendingCR=false,pendingStart=1,path='',line=1,column=0,previousCR=false,hasText=false,endedNewline=false,snippet='',lineSymbols=[];
  async function saveChunk(text,startLine,endLine,symbols) {
    if(!text)return;throwIfAborted(signal);
    await db.put('chunks',{uid,id,seq:manifest.chunks++,path,text,startLine,endLine,symbols,startsAfterCR:pendingCR});manifest.symbols+=symbols.length;
    onProgress?.({files:manifest.files.length+1,lines:manifest.totalLines+line-1,chunks:manifest.chunks});
    await new Promise(resolve=>setTimeout(resolve,0));throwIfAborted(signal);
  }
  async function consume(text) {
    manifest.totalBytes+=new TextEncoder().encode(text).length;
    if(manifest.totalBytes>CODE_LIMITS.bytes)throw new Error('Code Index: превышено 50 МиБ исходного текста; индекс не завершён');
    manifest.totalChars+=text.length;
    for(let at=0;at<text.length;){
      const part=text.slice(at,at+Math.min(CODE_LIMITS.chunkChars-pending.length,text.length-at));at+=part.length;
      for(let i=0;i<part.length;i++){
        const char=part[i];hasText=true;
        if(char==='\n'&&previousCR){previousCR=false;endedNewline=true;continue;}
        if(char==='\n'||char==='\r'){
          lineSymbols.push(...symbolAt(snippet,line));snippet='';line++;column=0;previousCR=char==='\r';endedNewline=true;
          if(manifest.totalLines+line-1>CODE_LIMITS.lines)throw new Error('Code Index: больше 1 000 000 строк; индекс не завершён');
        }else{previousCR=false;column++;endedNewline=false;if(snippet.length<16384)snippet+=char;}
      }
      pending+=part;
      if(pending.length>=CODE_LIMITS.chunkChars){const value=pending,marks=lineSymbols;pending='';lineSymbols=[];await saveChunk(value,pendingStart,endedNewline?line-1:line,marks);pendingStart=line;pendingCR=previousCR;}
    }
  }
  async function source(filePath,reader) {
    path=filePath;pending='';pendingCR=false;line=1;column=0;previousCR=false;hasText=false;endedNewline=false;snippet='';lineSymbols=[];pendingStart=1;
    const firstChunk=manifest.chunks,beforeChars=manifest.totalChars;
    await reader(consume);
    if(snippet)lineSymbols.push(...symbolAt(snippet,line));
    if(pending)await saveChunk(pending,pendingStart,hasText?(endedNewline?line-1:line):0,lineSymbols);
    else if(lineSymbols.length){const last=await db.get('chunks',[uid,id,manifest.chunks-1]);await db.put('chunks',{...last,symbols:[...last.symbols,...lineSymbols]});manifest.symbols+=lineSymbols.length;}
    const lines=hasText?(endedNewline?line-1:line):0;
    if(manifest.totalLines+lines>CODE_LIMITS.lines)throw new Error('Code Index: больше 1 000 000 строк; индекс не завершён');
    manifest.totalLines+=lines;manifest.files.push({path,lines,chars:manifest.totalChars-beforeChars,firstChunk,chunks:manifest.chunks-firstChunk});
  }
  function streamingDecoder(sample,truncated=false) {
    if(isProbablyBinaryText(sample))throw new Error('Файл содержит бинарные данные; индекс кода не строится');
    const encoding=detectTextEncoding(sample,{truncated});
    if(/^utf-32/.test(encoding)){
      let rest=new Uint8Array();const bom=encoding.endsWith('le')?[255,254,0,0]:[0,0,254,255];
      return {decode(input=new Uint8Array(),{stream=false}={}){const all=new Uint8Array(rest.length+input.length);all.set(rest);all.set(input,rest.length);const count=all.length-all.length%4,bytes=new Uint8Array(count+4);bytes.set(bom);bytes.set(all.subarray(0,count),4);rest=all.slice(count);return decodeAnyTextBuffer(bytes)+(!stream&&rest.length?'\ufffd':'');}};
    }
    return new TextDecoder(encoding);
  }
  async function readBlob(input,accept) {
    const sample=new Uint8Array(await input.slice(0,65536).arrayBuffer()),decoder=streamingDecoder(sample,input.size>sample.length);
    for(let offset=0;offset<input.size;offset+=65536){throwIfAborted(signal);let bytes=new Uint8Array(await input.slice(offset,offset+65536).arrayBuffer());
      if(decoder)await accept(decoder.decode(bytes,{stream:true}));
      else{if(offset){const next=new Uint8Array(bytes.length+4);next.set(sample.subarray(0,4));next.set(bytes,4);bytes=next;}await accept(decodeAnyTextBuffer(bytes));}}
    if(decoder)await accept(decoder.decode());
  }
  try{
    if(/\.(zip|jar|apk|epub)$/i.test(name)){
      const reader=new ZipReader(new CodeBlobReader(blob));let entries=0,declared=0;
      try{for await(const entry of reader.getEntriesGenerator()){
        throwIfAborted(signal);if(++entries>CODE_LIMITS.entries)throw new Error('Code Index: больше 10000 записей ZIP');
        let filePath;try{filePath=safePath(entry.filename);}catch{manifest.skipped.push({path:String(entry.filename).slice(0,250),reason:'unsafe'});continue;}
        if(entry.directory)continue;
        if(ignoredPath(filePath)||BINARY_EXTENSION.test(filePath)||entry.encrypted){manifest.skipped.push({path:filePath,reason:entry.encrypted?'encrypted':'binary-or-ignored'});continue;}
        if(!Number.isSafeInteger(entry.uncompressedSize)||entry.uncompressedSize<0||(declared+=entry.uncompressedSize)>CODE_LIMITS.bytes)throw new Error('Code Index: ZIP превышает 50 МиБ распакованных исходников');
        await source(filePath,async accept=>{
          let decoder,bytes=0,sampleParts=[],sampleLength=0;
          const init=async()=>{const sample=new Uint8Array(sampleLength);let at=0;for(const part of sampleParts){sample.set(part,at);at+=part.length;}decoder=streamingDecoder(sample,sampleLength<entry.uncompressedSize);if(!decoder)throw new Error('UTF-32 внутри ZIP: распакуйте файл отдельно для индексации');sampleParts=[];await accept(decoder.decode(sample,{stream:true}));};
          await entry.getData(new WritableStream({async write(input){throwIfAborted(signal);bytes+=input.length;if(bytes>entry.uncompressedSize||bytes>CODE_LIMITS.bytes)throw new Error('Неверный размер распаковки');
            for(let at=0;at<input.length;at+=65536){const part=input.subarray(at,at+65536);if(!decoder){sampleParts.push(part.slice());sampleLength+=part.length;if(sampleLength>=65536)await init();}else await accept(decoder.decode(part,{stream:true}));}}}),{checkSignature:true,signal,chunkSize:1024});
          if(!decoder)await init();await accept(decoder.decode());
        });
      }}finally{await reader.close();}
    }else await source(name,accept=>readBlob(blob,accept));
    throwIfAborted(signal);if(!manifest.files.length)throw new Error('В архиве не найдено доступных текстовых исходников');manifest.complete=true;manifest.updatedAt=new Date().toISOString();await db.put('manifests',manifest);return manifest;
  }catch(error){await deleteCodeIndex(uid,id);throw error;}
}
export async function* codeChunks(uid,id,{signal}={}) {
  const manifest=await getCodeIndex(uid,id);if(!manifest?.complete)throw new Error('Code Index отсутствует или не завершён');
  const db=await database();for(let seq=0;seq<manifest.chunks;seq++){throwIfAborted(signal);const chunk=await db.get('chunks',[uid,id,seq]);if(!chunk)throw new Error('Повреждён индекс, переиндексируйте файл');yield chunk;}
}
export async function codeIndexPage(uid,id,{offset=0,limit=100,signal}={}) {
  const manifest=await getCodeIndex(uid,id);if(!manifest?.complete)throw new Error('Индекс не найден');
  const rows=[];let seen=0;
  for(const file of manifest.files){if(seen++>=offset&&rows.length<limit)rows.push({kind:'file',path:file.path,line:1,endLine:file.lines});}
  for(const item of manifest.skipped){if(seen++>=offset&&rows.length<limit)rows.push({kind:'skipped:'+item.reason,path:item.path,line:0});}
  for await(const chunk of codeChunks(uid,id,{signal}))for(const symbol of chunk.symbols){if(seen++>=offset&&rows.length<limit)rows.push({...symbol,path:chunk.path});}
  return {rows,total:seen,next:offset+rows.length<seen?offset+rows.length:null};
}
export async function codeRange(uid,id,path,start=1,end=start+99,{signal,maxChars=200000}={}) {
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<1||end<start)throw new Error('Неверный диапазон строк');
  let text='',overflow=false;
  for await(const chunk of codeChunks(uid,id,{signal})){
    if(chunk.path!==path||chunk.endLine<start||chunk.startLine>end)continue;
    let line=chunk.startLine,from=chunk.startsAfterCR&&chunk.text[0]==='\n'?1:0;
    for(let i=from;i<chunk.text.length;i++)if(chunk.text[i]==='\n'||(chunk.text[i]==='\r'&&chunk.text[i+1]!=='\n')){
      if(line>=start&&line<=end){const part=chunk.text.slice(from,i+1);if(text.length+part.length>maxChars){overflow=true;break;}text+=part;}line++;from=i+1;
    }
    if(!overflow&&line>=start&&line<=end){const part=chunk.text.slice(from);if(text.length+part.length>maxChars)overflow=true;else text+=part;}
    if(overflow)break;
  }
  return {text,partial:overflow,path,start,end};
}
export async function closeCodeIndex(){if(opening)(await opening).close();opening=undefined;}
export async function getCodeChunk(uid,id,seq){owner(uid,id);return (await database()).get('chunks',[uid,id,seq]);}
