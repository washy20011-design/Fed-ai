import {throwIfAborted} from './sse.js';
import {readImageDataUrl} from './files.js';
export async function resolvePdfForModel(blob,{signal,maxPages=8}={}){
 throwIfAborted(signal);if(blob.size>40*1024**2)throw new Error('Для рендера PDF допустимо до 40 МиБ. Разделите документ.');
 if(!Promise.withResolvers)Promise.withResolvers=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
 const pdf=await import('pdfjs-dist/build/pdf.mjs'),worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');pdf.GlobalWorkerOptions.workerSrc=worker.default;
 const task=pdf.getDocument({data:new Uint8Array(await blob.arrayBuffer()),isEvalSupported:false,disableFontFace:true,useSystemFonts:true});
 const abort=()=>{void task.destroy().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
 try{
  throwIfAborted(signal);const doc=await task.promise,parts=[];let scans=0;
  for(let number=1;number<=Math.min(maxPages,doc.numPages);number++){
   throwIfAborted(signal);const page=await doc.getPage(number),content=await page.getTextContent(),text=content.items.map(item=>item.str||'').join(' ').trim();
   if(text.length>=40){parts.push({type:'text',text:`Страница PDF ${number}:\n${text}`});page.cleanup();continue;}
   scans++;const viewport=page.getViewport({scale:1.9});
   if(viewport.width*viewport.height>24000000||Math.max(viewport.width,viewport.height)>12000)throw new Error('Страница PDF слишком большая для безопасного рендера 1.9×; разделите или измените размер страницы.');
   const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height)):document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
   let render;const cancelRender=()=>render?.cancel();signal?.addEventListener('abort',cancelRender,{once:true});
   try{
    const context=canvas.getContext('2d',{alpha:false});if(!context)throw new Error('Canvas для PDF недоступен');
    render=page.render({canvasContext:context,viewport,background:'rgb(255,255,255)'});if(signal?.aborted)render.cancel();await render.promise;throwIfAborted(signal);
    const image=canvas.convertToBlob?await canvas.convertToBlob({type:'image/jpeg',quality:.90}):await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Не удалось создать изображение PDF')),'image/jpeg',.90));
    parts.push({type:'text',text:`Скан PDF, страница ${number}.`},{type:'image_url',image_url:{url:await readImageDataUrl(image,{signal}),detail:'high'}});
   }finally{signal?.removeEventListener('abort',cancelRender);canvas.width=canvas.height=1;page.cleanup();}
  }
  if(!scans)return null;
  if(doc.numPages>maxPages)parts.unshift({type:'text',text:`Внимание: в PDF ${doc.numPages} страниц; в этом запросе переданы только первые ${maxPages}. Остальные страницы не прочитаны. Для них прикрепите отдельный PDF.`});
  return parts;
 }catch(error){throwIfAborted(signal);throw error;}finally{signal?.removeEventListener('abort',abort);await task.destroy();}
}
