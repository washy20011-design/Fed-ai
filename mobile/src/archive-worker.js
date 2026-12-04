import JSZip from 'jszip';
import wasmURI from '@zip.js/zip.js/dist/zip-module.wasm?url';
import {ZipReader,BlobReader,TextWriter,configure} from '@zip.js/zip.js';
import {ignored,isCode,safePath,MB} from './file-policy.js';
import {putSource} from './file-db.js';
configure({useWebWorkers:false,wasmURI});
self.onmessage=async({data})=>{const {file,fileId,uid}=data;let bytes=0,count=0;const paths=[];try{
 async function save(path,size,read){path=safePath(path);if(ignored(path)||!isCode(path))return;if(++count>10000)throw Error('Более 10000 исходников: индексирование остановлено');if(size>2*MB)return;if(bytes+size>32*MB)throw Error('Индекс превысил 32 МБ: сузьте проект');const text=await read();if(new TextEncoder().encode(text).length>2*MB)throw Error('Распакованный файл превысил безопасный лимит');bytes+=size;await putSource({fileId,uid,path,text});paths.push({path,size});if(paths.length%50===0)self.postMessage({progress:paths.length});}
 if(file.size<=25*MB){const zip=await JSZip.loadAsync(await file.arrayBuffer());for(const entry of Object.values(zip.files)){if(entry.dir)continue;const declared=entry._data?.uncompressedSize;if(!Number.isFinite(declared))throw Error('Неизвестный размер записи ZIP');await save(entry.name,declared,()=>entry.async('string'));}}
 else{const zip=new ZipReader(new BlobReader(file));try{for await(const entry of zip.getEntriesGenerator()){if(entry.directory)continue;await save(entry.filename,entry.uncompressedSize,()=>entry.getData(new TextWriter()));}}finally{await zip.close();}}
 self.postMessage({done:true,paths,bytes});
 }catch(error){self.postMessage({error:error.message});}};
