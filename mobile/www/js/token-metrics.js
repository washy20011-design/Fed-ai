import {safeTokenText,imageSafeJson} from './vision-data.js';
// Heuristic occupancy only. API usage is the authoritative lifetime spend when available.
export function estimateWindowTokens(messages = []) {
  let tokens=0;
  for(const message of messages){tokens+=4;
    const parts=Array.isArray(message.content)?message.content:[{type:'text',text:String(message.content||'')}];
    for(const part of parts){if(part.type==='image_url')tokens+=900;else if(part.type==='text'){const code=/^\n?=== Файл:/.test(part.text);tokens+=Math.ceil(safeTokenText(part.text).length/(code?4:3.5));}}
    if(message.tool_calls)tokens+=Math.ceil(imageSafeJson(message.tool_calls).length/3.5);
  }
  return tokens;
}

// Text/Vision occupancy is separate from encoded wire bytes. Neither is billed API usage.
export function requestWeightLimit(tier='free',allowUncompressed=false){
 const normalized=String(tier||'free').toLowerCase();
 if(['free','none','basic'].includes(normalized))return 95_000;
 if(['pro','ultra','max','admin'].includes(normalized))return allowUncompressed===true?600_000:350_000;
 return 180_000;
}
export const IMAGE_WIRE_LIMITS=Object.freeze({freeBase64:350*1024,paidBase64:1536*1024,originalBase64:12*1024*1024,totalBase64:9*1024*1024,totalOriginalBase64:24*1024*1024});
export function imageWireStats(url=''){
 url=String(url);if(!url.startsWith('data:'))return {base64Chars:0,bytes:0,visionTokens:2500};
 const comma=url.indexOf(',');if(comma<0||!/^data:image\/[a-z0-9.+-]+;base64,/i.test(url.slice(0,comma+1)))return {base64Chars:Infinity,bytes:Infinity,visionTokens:2500};
 const base64Chars=url.length-comma-1,bytes=Math.max(0,Math.floor(base64Chars*3/4)-(url.endsWith('==')?2:url.endsWith('=')?1:0));
 return {base64Chars,bytes,visionTokens:Math.min(2500,1600+Math.ceil(bytes/(600*1024)*900))};
}
export function guardRequestTokenWeight(messages=[],tier='free',allowUncompressed=false){
 const maxAllowed=requestWeightLimit(tier,allowUncompressed);let estimatedTokens=0,imageBytes=0,imageBase64Chars=0,images=0;
 for(const msg of messages){if(typeof msg?.content==='string')estimatedTokens+=Math.ceil(msg.content.length/3.2);
  else if(Array.isArray(msg?.content))for(const part of msg.content){if(part?.type==='text')estimatedTokens+=Math.ceil(String(part.text||'').length/3.2);if(part?.type==='image_url'){const image=imageWireStats(part.image_url?.url||'');images++;imageBytes+=image.bytes;imageBase64Chars+=image.base64Chars;estimatedTokens+=image.visionTokens;}}
  if(msg?.tool_calls)estimatedTokens+=Math.ceil(imageSafeJson(msg.tool_calls).length/3.2);
 }
 const result={estimatedTokens,imageBytes,imageBase64Chars,images};
 if(!Number.isSafeInteger(estimatedTokens)||estimatedTokens>maxAllowed)return {...result,ok:false,message:`Запрос слишком тяжёлый (~${Math.round(estimatedTokens/1000)} тыс. токенов). Уменьшите текст или вложения.`};
 return {...result,ok:true};
}

// New charges carry a usage breakdown. Unclassified API totals are input, never
// guessed to be expensive output. Preserve the provider total exactly.
export function billingTokenSplit(totalTokens,usage={}){
 if(!Number.isSafeInteger(totalTokens)||totalTokens<0)throw new Error('Некорректный расход токенов');
 const valid=n=>Number.isSafeInteger(n)&&n>=0;
 let prompt,completion;
 if(valid(usage?.prompt_tokens)){prompt=Math.min(totalTokens,usage.prompt_tokens);completion=valid(usage?.completion_tokens)?Math.min(totalTokens-prompt,usage.completion_tokens):totalTokens-prompt;prompt=totalTokens-completion;}
 else if(valid(usage?.completion_tokens)){completion=Math.min(totalTokens,usage.completion_tokens);prompt=totalTokens-completion;}
 else {prompt=totalTokens;completion=0;}
 return {prompt_tokens:prompt,completion_tokens:completion,total_tokens:totalTokens};
}
export function weightedTokenUsage(totalTokens,usage,multiplier=1){
 if(!Number.isFinite(multiplier)||multiplier<1)throw new Error('Некорректный множитель');
 const split=billingTokenSplit(totalTokens,usage),tokens=Math.ceil(split.prompt_tokens+split.completion_tokens*multiplier);
 if(!Number.isSafeInteger(tokens))throw new Error('Слишком большой расход токенов');
 return tokens;
}

// Deterministic v3 package pricing, independent of API usage and image wire length.
export const PHOTO_USER_TOKENS=15000;
export const TASK_TOKEN_RANGES=Object.freeze({simple:{light:[1000,5000],medium:[3000,10000],heavy:[7000,20000]},reasoning:{light:[5000,20000],medium:[10000,30000],heavy:[20000,50000]}});
export function classifyTask({text='',attachments=0,effort='none',mode='',output='',thinking=false}={}){
 if(output.length>2500&&/\b(?:function|const|import|export|class|def|return|SELECT)\b|=>/.test(output))return 'coding';
 if(/code|studio|repo|agent/i.test(mode)||/код|программ|вайбкод|репозит|github|\b(?:code|coding|function|debug|repository|implement|javascript|python|typescript)\b/iu.test(text)||[...output.matchAll(/```[^\n]*\n([\s\S]*?)(?:```|$)/g)].reduce((n,m)=>n+m[1].length,0)>2500)return 'coding';
 if(thinking||['medium','high','xhigh','max'].includes(effort)||/реши|докажи|подумай|проанализируй|анализ|разбор|\b(?:solve|prove|analy[sz]e|reason)\b/iu.test(text))return 'reasoning';
 return text.trim().length<=90&&!attachments&&!/[`{};]|=>/.test(text)?'simple':'reasoning';
}
export function calculateUserCharge({tierClass='heavy',planMultiplier=1,text='',photoCount=0,attachmentCount=0,mode='',effort='none',output='',thinking=false,contextChars=0}={}){
 if(!['light','medium','heavy'].includes(tierClass)||![1,2].includes(planMultiplier)||!Number.isSafeInteger(photoCount)||photoCount<0||!Number.isSafeInteger(contextChars)||contextChars<0)throw new Error('Некорректные входы тарификации');
 const taskLevel=classifyTask({text,attachments:Math.max(photoCount,attachmentCount),effort,mode,output,thinking});
 // Saturating ranges reach their ceiling at 4000/12000 output characters.
 // Coding remains open-ended: 50k + 8 tokens/output character + 1/context character.
 const taskTokens=taskLevel==='coding'?50000+Math.ceil(safeTokenText(output).length*8+contextChars):(()=>{const [min,max]=TASK_TOKEN_RANGES[taskLevel][tierClass];return Math.round(min+(max-min)*Math.min(1,safeTokenText(output).length/(taskLevel==='simple'?4000:12000)));})();
 const photoTokens=photoCount*PHOTO_USER_TOKENS,userChargedTokens=Math.round((photoTokens+taskTokens)*planMultiplier);
 if(!Number.isSafeInteger(userChargedTokens))throw new Error('Стоимость превышает безопасный диапазон');
 return {billingVersion:3,tierClass,taskLevel,photoCount,photoTokens,taskTokens,planMultiplier,userChargedTokens};
}
export function userChargeInput(payload,{mode='',attachmentCount}={}){
 const latest=payload.messages?.findLast(m=>m.role==='user'),parts=Array.isArray(latest?.content)?latest.content:[{type:'text',text:latest?.content||''}];
 return {text:parts.filter(p=>p.type==='text').map(p=>safeTokenText(p.text)).join('\n'),photoCount:parts.filter(p=>p.type==='image_url').length,attachmentCount:attachmentCount??parts.filter(p=>p.type==='image_url').length,mode,effort:payload.reasoning_effort||(payload.thinking?.type==='enabled'?'medium':'none'),contextChars:(payload.messages||[]).reduce((n,m)=>n+safeTokenText(typeof m.content==='string'?m.content:(m.content||[]).filter(p=>p.type==='text').map(p=>p.text).join('\n')).length,0)};
}
