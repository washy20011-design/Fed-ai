// Pure request projection: visible history and original attachments are never deleted.
export function attachmentCharacters(file){return file.codeIndex?.totalChars??file.archive?.totalChars??file.textChars??file.size??0;}
export function attachmentReference(file){
 const name=file.name||file.path||'вложение';
 if(file.kind==='image'||/\.(jpe?g|png|webp|gif)$/i.test(name))return '[Фото: '+name+' — '+(file.sentToModelAt?'передано выше':'прикреплено ранее')+']';
 return '[Файл: '+name+(file.codeIndex?.totalLines?' ('+file.codeIndex.totalLines+' стр.)':'')+' — '+(file.sentToModelAt?'передан выше':'прикреплён ранее')+']';
}
export function requestHistory(messages,{maxMessages=10,maxTokens=24000,keepAll=false}={}){
 messages=messages.filter(message=>!(message.role==='assistant'&&['error','interrupted','stopped'].includes(message.status)&&(!message.content||message.content===message.error)));
 const latest=messages.findLast(message=>message.role==='user');
 const selected=(keepAll?messages:messages.slice(-maxMessages)).map(message=>({...message,content:message.webSearched?(Array.isArray(message.content)?[...message.content,{type:'text',text:'[Веб-поиск выполнен ранее]'}]:String(message.content||'')+'\n[Веб-поиск выполнен ранее]'):message.content,attachments:(message.attachments||[]).map(file=>message!==latest?Object.fromEntries(Object.entries({...file,referenceOnly:true}).filter(([key])=>key!=='dataUrl')): {...file,referenceOnly:false})}));
 if(keepAll)return selected;
 const encoder=new TextEncoder(),bytes=text=>encoder.encode(text).length;
 let remaining=maxTokens;const output=[];
 for(let i=selected.length-1;i>=0;i--){
  const message=selected[i];if(message.role==='user'&&message===selected.findLast(m=>m.role==='user')&&Array.isArray(message.content)){const cost=message.content.reduce((n,p)=>n+(p.type==='image_url'?1600:bytes(String(p.text||''))),64);if(cost>remaining)throw new Error('Текущий вопрос и фото не помещаются в контекст; они не обрезаны');remaining-=cost;output.unshift(message);continue;}let content=typeof message.content==='string'?message.content:JSON.stringify(message.content||'');
  const refs=(message.attachments||[]).filter(file=>file.referenceOnly).map(attachmentReference).join('\n');
  const small=(message.attachments||[]).filter(file=>!file.referenceOnly&&message.id!==latest?.id).reduce((n,file)=>n+attachmentCharacters(file),0);
  const overhead=bytes(refs)+small+64;
  if(remaining<=overhead&&output.length)break;
  const cap=Math.max(0,remaining-overhead);
  if(bytes(content)>cap){
    let low=0,high=content.length;
    while(low<high){const mid=Math.ceil((low+high)/2);if(bytes(content.slice(-mid))<=cap)low=mid;else high=mid-1;}
    content=low?content.slice(-low):'';if(/^[\uDC00-\uDFFF]/.test(content))content=content.slice(1);
  }
  remaining-=bytes(content)+overhead;output.unshift({...message,content});
 }
 while(output.length&&output[0].role!=='user')output.shift();
 return output;
}
