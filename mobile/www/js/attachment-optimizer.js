import {clipTokenBound,textTokenBound} from './api-budget.js';
export function cleanDocument(text){
 const pages=String(text).split('\f');
 if(pages.length>=3){const counts=new Map();for(const page of pages){const lines=page.split('\n').map(s=>s.trim()).filter(Boolean);for(const line of new Set([lines[0],lines.at(-1)]))if(line)counts.set(line,(counts.get(line)||0)+1);}for(let i=0;i<pages.length;i++){const lines=pages[i].split('\n');for(const index of [lines.findIndex(s=>s.trim()),lines.findLastIndex(s=>s.trim())])if(index>=0&&(counts.get(lines[index].trim())||0)>=3)lines[index]='';pages[i]=lines.join('\n');}}
 return pages.join('\n\n').replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000B\u000E-\u001F\u007F\uFFFD]/g,'').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
export function compactCode(text,{preserveWhitespace=false,studio=false,language=''}={}){
 if(preserveWhitespace||studio)return text;
 // Indentation and whitespace inside literals can be program data (Python/YAML/Make/template strings).
 // Never blindly replace leading spaces. Skip ambiguous multiline literals entirely.
 if(/`|'''|"""|<pre\b|<textarea\b|R"[^\n(]{0,16}\(|\br#{0,16}"|<<|\\\r?\n/i.test(text))return text;
 const rows=text.split('\n').filter(line=>line.trim()).map(line=>line.trimEnd());
 const braces=/^(js|jsx|mjs|cjs|ts|tsx|css|java|kt|cpp|c|h|go|rs)$/.test(language);
 const uniformPython=language==='py'&&!/\t/.test(text)&&rows.every(line=>{const n=line.match(/^ */)[0].length;return n%4===0;});
 return rows.map(line=>braces?line.replace(/^ {4,}/,'  '):uniformPython?line.replace(/^ +/,spaces=>' '.repeat(spaces.length/2)):line).join('\n');
}
export function compactDelimited(text,separator=','){
 const rows=[];let row=[],field='',quoted=false,wasQuoted=false;
 for(let i=0;i<=text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else{quoted=!quoted;wasQuoted=true;}}else if(!quoted&&(c===separator||c==='\n'||c===undefined)){row.push(wasQuoted?field:field.trim());field='';wasQuoted=false;if(c!==separator){if(row.some(v=>v!==''))rows.push(row);row=[];}}else if(c!=='\r'||quoted)field+=c;}
 if(quoted)return text;
 const width=rows.reduce((n,r)=>Math.max(n,r.length),0),columns=Array.from({length:width},(_,i)=>i).filter(i=>rows.some(r=>(r[i]||'')!==''));
 return rows.map(r=>columns.map(i=>{const v=r[i]||'';return /["\r\n]/.test(v)||v.includes(separator)?'"'+v.replace(/"/g,'""')+'"':v;}).join(separator)).join('\n');
}
export function compactLogs(text){const rows=text.split(/\r?\n/),out=[];for(let i=0;i<rows.length;i++){let n=1;while(i+1<rows.length&&rows[i+1]===rows[i]){n++;i++;}out.push(rows[i]+(n>1?' (повторилось '+n+' раз)':''));}return out.join('\n');}
export function optimizeTextForApi(text,name,{fullPass=false,preserveWhitespace=false,studio=false,maxTokens=20000}={}){
 const original=String(text),ext=String(name).toLowerCase().split('.').at(-1);let optimized=original,kind='document';
 if(ext==='json'){kind='data';try{optimized=JSON.stringify(JSON.parse(original));}catch{optimized=original;}}
 else if(['csv','tsv'].includes(ext)){kind='data';optimized=compactDelimited(original,ext==='tsv'?'\t':',');}
 else if(ext==='log'){kind='data';optimized=compactLogs(original);}
 else if(/^(py|js|jsx|mjs|cjs|ts|tsx|html|css|java|kt|cpp|c|h|go|rs|sql|xml|yaml|yml|toml|ini|sh|makefile|zip|jar|apk)$/.test(ext)){kind='code';optimized=compactCode(original,{preserveWhitespace:preserveWhitespace||(['yaml','yml'].includes(ext)&&/[:>-]\s*[|>][+-]?\s*$/m.test(original)),studio,language:ext});}
 else optimized=cleanDocument(original);
 const total=textTokenBound(optimized);let partial=false;
 if(!fullPass&&kind!=='code'&&total>maxTokens){
  const head=clipTokenBound(optimized,Math.min(14000,Math.floor(maxTokens*.7))),tailBytes=Math.min(4000,Math.floor(maxTokens*.2));
  // Reverse by Unicode code point to preserve non-BMP symbols in the tail.
  const tail=Array.from(clipTokenBound(Array.from(optimized.slice(-tailBytes*2)).reverse().join(''),tailBytes)).reverse().join('');
  const headings=optimized.split('\n').filter(s=>/^#{1,6}\s|^\d+[.)]\s|^[А-ЯA-Z][^.!?]{2,90}:?$/.test(s)).slice(0,50).join('\n');
  optimized=head+'\n[Выборка: начало + конец, не полный анализ. Всего '+original.length+' символов; безопасная оценка '+total+' ток. Карта разделов:\n'+clipTokenBound(headings,700)+']\n'+tail;partial=true;
 }
 return {text:optimized,rawChars:original.length,optimizedChars:optimized.length,estimatedTokens:Math.ceil(optimized.length/3.5),tokenBound:textTokenBound(optimized),partial,kind};
}

export function isFreeImageTier(tier='free'){return ['free','none','basic'].includes(String(tier||'free').toLowerCase());}
export function getImageCompressionProfile(tier='free',allowUncompressed=false){
 const normalized=String(tier||'free').toLowerCase();
 if(allowUncompressed===true&&['pro','ultra','max','admin'].includes(normalized))return {maxSide:0,quality:1,mimeType:'original',detail:'high'};
 return {maxSide:768,quality:0.58,mimeType:'image/jpeg',detail:'low'};
}
// Only small, already-produced outputs are remembered to avoid repeated JPEG encoding.
// Originals remain in the device file store, not in a global Base64 cache.
export const LARGE_IMAGE_BASE64_THRESHOLD=220*1024;
export function imageDataUrlBytes(url=''){const encoded=String(url).slice(String(url).indexOf(',')+1);return Math.floor(encoded.length*3/4)-(encoded.endsWith('==')?2:encoded.endsWith('=')?1:0);}
const encodedImages=new Map();let encodedBytes=0;
export async function compressImageForTier(dataUrl,tier='free',allowUncompressed=false){
 const profile=getImageCompressionProfile(tier,allowUncompressed);
 if(!profile.maxSide||!String(dataUrl).startsWith('data:image/'))return {dataUrl,detail:profile.detail};
 const key=profile.maxSide+':'+profile.quality;
 if(encodedImages.get(dataUrl)===key)return {dataUrl,detail:profile.detail};
 if(typeof Image==='undefined'||typeof document==='undefined')throw new Error('Обработка фото недоступна; изображение не отправлено');
 return new Promise((resolve,reject)=>{
  const image=new Image();let finished=false;
  const timer=setTimeout(()=>fail(new Error('Таймаут обработки фото; изображение не отправлено')),30000);
  function finish(){finished=true;clearTimeout(timer);image.onload=image.onerror=null;image.src='';}
  function fail(error){if(finished)return;finish();reject(error);}
  image.onerror=()=>fail(new Error('Не удалось декодировать фото; оригинал не отправлен'));
  image.onload=()=>{if(finished)return;let canvas;
   try{const w=image.naturalWidth||image.width,h=image.naturalHeight||image.height;if(!w||!h||w*h>40_000_000)throw new Error('Фото повреждено или больше 40 мегапикселей');
    const scale=Math.min(1,profile.maxSide/Math.max(w,h));canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
    const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw new Error('Canvas недоступен; фото не отправлено');
    ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.filter='contrast(1.08)';ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const optimized=canvas.toDataURL('image/jpeg',profile.quality);if(!optimized.startsWith('data:image/jpeg;base64,'))throw new Error('Не удалось сжать фото');
    if(optimized.length<=8*1024*1024){while(encodedImages.size&&(encodedImages.size>=12||encodedBytes+optimized.length>8*1024*1024)){const first=encodedImages.keys().next().value;encodedBytes-=first.length;encodedImages.delete(first);}if(!encodedImages.has(optimized)){encodedImages.set(optimized,key);encodedBytes+=optimized.length;}}
    finish();resolve({dataUrl:optimized,detail:profile.detail});
   }catch(error){fail(error);}finally{if(canvas)canvas.width=canvas.height=1;}
  };image.src=dataUrl;
 });
}
export function stripHistoricalImages(messages=[]){
 const lastUserIdx=messages.findLastIndex(m=>m?.role==='user');
 return messages.map((msg,idx)=>{if(idx===lastUserIdx)return msg;
  const content=Array.isArray(msg?.content)?msg.content.map(part=>part?.type==='image_url'?{type:'text',text:'[Изображение из предыдущего шага диалога]'}:part?.type==='text'?{...part,text:String(part.text||'').replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/gi,'[Изображение из предыдущего шага диалога]')}:part):typeof msg?.content==='string'?msg.content.replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/gi,'[Изображение из предыдущего шага диалога]'):msg?.content;
  return {...msg,content, ...(msg?.attachments?{attachments:msg.attachments.map(file=>{const {dataUrl,previewDataUrl,imageBlob,...reference}=file;return {...reference,referenceOnly:true};})}:{})};
 });
}
export async function optimizeMessageImages(messages,{tier='free',allowUncompressed=false}={}){
 const cleaned=stripHistoricalImages(messages),result=[];
 for(const message of cleaned){if(!Array.isArray(message.content)){result.push(message);continue;}const content=[];
  for(const part of message.content){if(part?.type!=='image_url'){content.push(part);continue;}const image=await compressImageForTier(part.image_url.url,tier,allowUncompressed);content.push({type:'image_url',image_url:{url:image.dataUrl}});}
  result.push({...message,content});
 }return result;
}

export async function prepareImagesBeforeGuard(messages,{tier='free',allowUncompressed=false}={}){
 const cleaned=stripHistoricalImages(messages),last=cleaned.findLastIndex(m=>m?.role==='user'),current=cleaned[last];
 if(Array.isArray(current?.content)&&getImageCompressionProfile(tier,allowUncompressed).maxSide){
  const content=[];for(const part of current.content){const url=part?.image_url?.url;
   if(part?.type==='image_url'&&typeof url==='string'&&url.slice(url.indexOf(',')+1).length>LARGE_IMAGE_BASE64_THRESHOLD){
    const image=await compressImageForTier(url,tier,allowUncompressed);content.push({type:'image_url',image_url:{url:image.dataUrl}});
   }else content.push(part);
  }cleaned[last]={...current,content};
 }
 // Small and legacy images still receive their tier profile; outputs already
 // encoded during attachment are recognized by the bounded cache.
 return optimizeMessageImages(cleaned,{tier,allowUncompressed});
}
