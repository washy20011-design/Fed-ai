import {chromium} from '@playwright/test';
import JSZip from 'jszip';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true});
try{const page=await browser.newPage({viewport:{width:390,height:844}});await page.route('https://**/*',r=>r.abort());await page.goto(process.env.UI_TEST_URL||'http://localhost:5174');await page.waitForSelector('#files',{state:'attached'});
 const zip=new JSZip();zip.file('src/auth.ts','export const login = () => "working-login";');zip.file('node_modules/ignored.ts','DO_NOT_INCLUDE');const small=await zip.generateAsync({type:'nodebuffer'});
 await page.locator('#files').setInputFiles({name:'small.zip',mimeType:'application/zip',buffer:small});
 const result=await page.evaluate(async()=>{const {importFiles,attachmentContext}=await import('/src/files.js');const metadata=await importFiles([...document.querySelector('#files').files],'browser-fixture',{role:'user'});const context=await attachmentContext(metadata,'browser-fixture','login');return {metadata,context};});assert.equal(result.metadata[0].indexedFiles,1);assert.match(result.context.text,/working-login/);assert.doesNotMatch(result.context.text,/DO_NOT_INCLUDE/);assert.equal(result.metadata[0].data_url,undefined);
 // Force the streaming zip.js path (>25 MiB compressed archive), without sending any cloud data.
 zip.file('payload.bin',new Uint8Array(26*1024*1024));const large=await zip.generateAsync({type:'nodebuffer',compression:'STORE'});await page.locator('#files').setInputFiles({name:'large.zip',mimeType:'application/zip',buffer:large});
 const big=await page.evaluate(async()=>{const {importFiles,attachmentContext}=await import('/src/files.js');const files=[...document.querySelector('#files').files];let rejected=false;try{await importFiles(files,'browser-fixture',{role:'user'});}catch{rejected=true;}const metadata=await importFiles(files,'browser-fixture',{role:'admin'});return {rejected,metadata,context:await attachmentContext(metadata,'browser-fixture','login')};});assert.equal(big.rejected,true);assert.equal(big.metadata[0].indexedFiles,1);assert.match(big.context.text,/working-login/);
 const image=await page.evaluate(async()=>{const {compressImage}=await import('/src/files.js');const c=document.createElement('canvas');c.width=4000;c.height=2000;c.getContext('2d').fillRect(0,0,4000,2000);const blob=await new Promise(r=>c.toBlob(r));const compressed=await compressImage(blob);const bitmap=await createImageBitmap(compressed);return {width:bitmap.width,height:bitmap.height,type:compressed.type};});assert.deepEqual(image,{width:1600,height:800,type:'image/jpeg'});
 console.log('IndexedDB + JSZip + streaming zip.js + role limits + relevant context + canvas compression browser checks passed.');
}finally{await browser.close();}
