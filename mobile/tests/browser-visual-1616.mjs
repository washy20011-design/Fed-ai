import {createServer} from 'vite';import {chromium} from '@playwright/test';import fs from 'node:fs';import assert from 'node:assert/strict';
const server=await createServer({configFile:false,root:process.cwd()+'/www',logLevel:'error',server:{port:5196},plugins:[{name:'blank',configureServer(s){s.middlewares.use('/__visual1616',(q,r)=>{r.setHeader('Content-Type','text/html');r.end('<meta charset="utf-8">');});}}]});let browser;
try{await server.listen();browser=await chromium.launch({args:['--no-sandbox']});const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://localhost:5196/__visual1616');
const scan=fs.readFileSync('tests/fixtures/scan-1616.pdf').toString('base64'),text=fs.readFileSync('tests/fixtures/text-1616.pdf').toString('base64');
const result=await page.evaluate(async({scan,text})=>{
 const {resolvePdfForModel}=await import('/js/pdf-vision.js'),{readImageDataUrl,readBlobBytes,compressImage}=await import('/js/files.js');
 const blob=s=>new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],{type:'application/pdf'});
 const parts=await resolvePdfForModel(blob(scan)),images=parts.filter(p=>p.type==='image_url');if(images.length!==8)throw Error('Expected eight scan pages');if(!parts[0].text.includes('9 страниц'))throw Error('Missing truncation notice');
 const img=new Image();img.src=images[0].image_url.url;await img.decode();if(img.width!==570||img.height!==760)throw Error('Expected 1.9x scan raster');
 if(await resolvePdfForModel(blob(text))!==null)throw Error('Text PDF should retain text extraction');
 const b=new Blob([new Uint8Array([1,2,3,4])],{type:'image/png'}),old=FileReader.prototype.readAsDataURL;
 FileReader.prototype.readAsDataURL=function(){queueMicrotask(()=>this.onerror?.(new Event('error')));};let value;try{value=await readImageDataUrl(b);}finally{FileReader.prototype.readAsDataURL=old;}if(value!=='data:image/png;base64,AQIDBA==')throw Error('Data URL fallback altered bytes');
 Object.defineProperty(b,'arrayBuffer',{value:async()=>{throw Error('Simulated provider read error');}});const bytes=new Uint8Array(await readBlobBytes(b));if(bytes.join(',')!=='1,2,3,4')throw Error('ArrayBuffer fallback failed');
 const canvas=document.createElement('canvas');canvas.width=180;canvas.height=260;const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,180,260);ctx.fillStyle='black';ctx.fillText('ORIGINAL',10,30);const original=await new Promise(r=>canvas.toBlob(r,'image/jpeg',.95));
 const original64=await readImageDataUrl(original);for(const tier of ['pro','admin']){const prepared=await compressImage(original,{tier,allowUncompressed:true});if(prepared.dataUrl!==original64||!prepared.originalQuality)throw Error('Original changed');}
 return {pages:images.length,width:img.width,height:img.height,fallbacks:true,originals:true};
},{scan,text});assert.equal(result.pages,8);assert.deepEqual(errors,[]);console.log('PASS PDF scans (8 of 9, 1.9x, explicit limit), text-layer PDF, FileReader/arrayBuffer fallbacks and exact Pro/Admin original bytes',result);
}finally{await browser?.close();await server.close();}
