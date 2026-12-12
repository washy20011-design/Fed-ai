import {optimizeMessageImages} from './attachment-optimizer.js';
import {assertImageRequestBudget} from './attachment-budget.js';
import {throwIfAborted} from './sse.js';
import {isImageAttachment,requireImageDataUrl} from './vision-data.js';
export const VISUAL_BATCH_TRIGGER=3.5*1024**2,VISUAL_BATCH_TARGET=3.2*1024**2;
export function originalImageBytes(part){const url=part.image_url.url,base64=url.slice(url.indexOf(',')+1);return Math.floor(base64.length*3/4)-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);}
export function splitOriginalImages(images){const result=[];let group=[],size=0;for(const image of images){const bytes=originalImageBytes(image);if(group.length&&(group.length===2||size+bytes>VISUAL_BATCH_TARGET)){result.push(group);group=[];size=0;}group.push(image);size+=bytes;}if(group.length)result.push(group);return result;}
export function visualBatchConfirmation({parts,oversized}){return `Оригиналы будут распознаны за ${parts} запросов, затем будет выполнен итоговый запрос. Каждый вызов может тарифицироваться отдельно. Итог строится по распознанному тексту, а не по всем фотографиям одновременно; возможны ошибки распознавания.${oversized?' Один из оригиналов больше целевого пакета 3,2 МиБ; уменьшить его без изменения файла нельзя, и шлюз всё ещё может его отклонить.':''} Продолжить?`;}
export async function prepareVisualHistory(messages,{resolveAttachment,tier,allowUncompressed=false,signal,onProgress=()=>{}}={}){
 const at=messages.findLastIndex(m=>m.role==='user');if(at<0)return {messages,batched:false};
 const current=messages[at],visual=(current.attachments||[]).filter(a=>isImageAttachment(a)||/\.pdf$/i.test(a.name||'')||a.type==='application/pdf');
 if(!visual.length)return {messages,batched:false};
 const remaining=(current.attachments||[]).filter(a=>!visual.includes(a)),parts=[];
 for(const file of visual){throwIfAborted(signal);onProgress('Чтение вложения: '+(file.name||'изображение'));const resolved=await resolveAttachment({...file,referenceOnly:false},{signal,optimizeForApi:true,maxTextChars:1000000});if(!Array.isArray(resolved)||!resolved.length)throw new Error('Вложение не содержит доступного содержимого');if(isImageAttachment(file)&&!resolved.some(p=>p.type==='image_url'))throw new Error('Фото не удалось прочитать: текстовая подмена запрещена');parts.push({type:'text',text:'Вложение: '+(file.name||'изображение')},...resolved);}
 const originalContent=Array.isArray(current.content)?current.content:[{type:'text',text:String(current.content||'Опиши изображение и ответь на вопросы на нём')}];
 let content=[...originalContent,...parts];
 if(tier)content=(await optimizeMessageImages([{role:'user',content}],{tier,allowUncompressed}))[0].content;
 const images=content.filter(p=>p.type==='image_url');for(const image of images)requireImageDataUrl(image.image_url?.url);
 // Fail locally above the wire limit, never pay for OCR and substitute a transcript.
 if(tier&&images.length)assertImageRequestBudget([{role:'user',content}],tier,1500,undefined,allowUncompressed);
 const bytes=images.reduce((n,p)=>n+originalImageBytes(p),0);
 return {messages:messages.map((m,i)=>i===at?{...m,content,attachments:remaining}:m),batched:false,visualCount:images.length,bytes};
}
