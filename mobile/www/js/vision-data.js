export const IMAGE_READ_ERROR='Не удалось прочитать файл изображения';
export function validJpegDataUrl(value){
 if(typeof value!=='string'||value.length<=200||value.length>12*1024**2||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return false;
 try{const bytes=atob(value.slice(value.indexOf(',')+1));return bytes.length>100&&bytes.charCodeAt(0)===255&&bytes.charCodeAt(1)===216&&bytes.charCodeAt(2)===255&&bytes.charCodeAt(bytes.length-2)===255&&bytes.charCodeAt(bytes.length-1)===217;}catch{return false;}
}
export function requireJpegDataUrl(value){if(!validJpegDataUrl(value))throw new Error(IMAGE_READ_ERROR);return value;}
export function isImageAttachment(file){return !!(file?.isImage||file?.kind==='image'||/^image\//i.test(file?.type||'')||/\.(jpe?g|png|webp|gif|bmp)$/i.test(file?.name||''));}
export function withoutInlineData(value){
 if(Array.isArray(value))return value.map(withoutInlineData);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!['dataUrl','previewDataUrl','imageBlob'].includes(key)).map(([key,item])=>[key,withoutInlineData(item)]));return value;
}

export const DEFAULT_IMAGE_TOKEN_COST=900;
export function imageTokenCost(file={}){const value=Number(file.tokenCost);return Number.isFinite(value)&&value>0?Math.min(1500,Math.floor(value)):DEFAULT_IMAGE_TOKEN_COST;}
export function safeTokenText(value){
 const text=String(value??'');
 return text.replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/gi,'[image]');
}
export function jpegDataBlob(value){const binary=atob(requireJpegDataUrl(value).split(',')[1]);return new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:'image/jpeg'});}
export function imageSafeJson(value){return JSON.stringify(value,(key,item)=>{
 if(['dataUrl','previewDataUrl','base64','imageBlob'].includes(key))return undefined;
 if(item instanceof Blob)return undefined;
 return typeof item==='string'?safeTokenText(item):item;
});}

export function validImageDataUrl(value){
 if(typeof value!=='string'||value.length>60*1024**2)return false;
 const match=/^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);if(!match)return false;
 try{const b=atob(match[2].slice(0,64));if(match[1]==='jpeg'){const all=atob(match[2]);return all.length>100&&all.charCodeAt(0)===255&&all.charCodeAt(1)===216&&all.charCodeAt(2)===255&&all.lastIndexOf('\xff\xd9')>=100;}if(match[1]==='png')return b.startsWith('\x89PNG\r\n\x1a\n');if(match[1]==='webp')return b.startsWith('RIFF')&&b.slice(8,12)==='WEBP';return /^GIF8[79]a/.test(b);}catch{return false;}
}
export function requireImageDataUrl(value){if(!validImageDataUrl(value))throw new Error(IMAGE_READ_ERROR);return value;}
export function imageDataBlob(value){const url=requireImageDataUrl(value),binary=atob(url.split(',')[1]);return new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:url.slice(5,url.indexOf(';'))});}
