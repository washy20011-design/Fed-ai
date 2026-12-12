import { assertRequestBudget, transferFullPass, getChatPolicy, requestTokenBound } from './api-budget.js';
import { throwIfAborted } from './sse.js';
const definition={type:'function',function:{name:'read_code_lines',description:'Читать точные строки исходного файла из локального Code Index вложений. Только чтение, без выполнения кода. Доступны любые проиндексированные строки, не только сжатая память.',parameters:{type:'object',properties:{path:{type:'string'},startLine:{type:'integer',minimum:1},endLine:{type:'integer',minimum:1}},required:['path','startLine','endLine'],additionalProperties:false}}};
const indexDefinition={type:'function',function:{name:'list_code_index',description:'Локальная полная карта файлов/классов/функций/роутов/импортов с точными строками, постранично. Без attachmentName возвращает список вложений. С точным attachmentName возвращает страницу его карты. Для продолжения используйте next как offset.',parameters:{type:'object',properties:{attachmentName:{type:'string'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},additionalProperties:false}}};
export async function* streamWithCodeTools(pool,payload,{files,attachments=[],signal,confirmRead,onAccounting,onPayload,webSearch,onWebWarning}={}) {
  const refs=attachments.filter(file=>file.codeIndex),codeEnabled=refs.length>0&&!!files?.codeLines,enabled=codeEnabled||!!webSearch;
  let current=transferFullPass(payload,{...payload,...(codeEnabled?{tools:[...(payload.tools||[]),definition,indexDefinition],tool_choice:'auto'}:{})}),round=0;
  while(true){
    throwIfAborted(signal);assertRequestBudget(current);onPayload?.(current);const calls=new Map();let content='',visible=false;
    try{for await(const event of pool.stream(current,{signal,onAccounting})){
      if(enabled&&event.type==='tool_calls'){
        for(const delta of event.calls||[]){const index=delta.index??0;if(!Number.isInteger(index)||index<0||index>7)throw new Error('Слишком много запросов к Code Index');
          const old=calls.get(index)||{id:'',type:'function',function:{name:'',arguments:''}};
          if(delta.id)old.id+=delta.id;if(delta.function?.name)old.function.name+=delta.function.name;if(delta.function?.arguments)old.function.arguments+=delta.function.arguments;
          if(old.id.length>200||old.function.name.length>100||old.function.arguments.length>8000)throw new Error('Некорректный запрос Code Index');calls.set(index,old);
        }
      }else{if(event.type==='text'){content+=event.text||'';visible ||= !!event.text;}yield event;}
    }}catch(error){if(!visible&&!round&&current.tools?.some(t=>t.function?.name==='web_search')&&[400,404,422].includes(error.status)){const next={...current};delete next.tools;delete next.tool_choice;current=transferFullPass(current,next);onWebWarning?.('Шлюз не поддерживает инструменты; используется клиентский авто-поиск');round++;continue;}throw error;}
    if(!calls.size)return;
    yield {type:'code_tool_request'};
    if(++round>8)throw new Error('Достигнут предел 8 дополнительных запросов чтения кода');
    const requests=[...calls.values()].map(call=>{
      if(call.function.name==='web_search'&&webSearch&&call.id){const args=JSON.parse(call.function.arguments);if(typeof args.query!=='string'||!args.query.trim()||args.query.length>1000)throw new Error('Неверный запрос веб-поиска');return {call,args,web:true};}
      if(!['read_code_lines','list_code_index'].includes(call.function.name)||!call.id)throw new Error('Разрешено только чтение локального Code Index');
      const args=JSON.parse(call.function.arguments),listing=call.function.name==='list_code_index';
      if(listing){args.offset??=0;args.limit??=100;if(!Number.isInteger(args.offset)||args.offset<0||!Number.isInteger(args.limit)||args.limit<1||args.limit>100||(args.attachmentName!==undefined&&typeof args.attachmentName!=='string'))throw new Error('Неверная страница Code Index');}
      else if(typeof args.path!=='string'||!Number.isInteger(args.startLine)||!Number.isInteger(args.endLine)||args.startLine<1||args.endLine<args.startLine||args.endLine-args.startLine>2000)throw new Error('Запросите до 2000 строк кода за одно чтение');
      args.listing=listing;
      return {call,args};
    });
    const codeRequests=requests.filter(item=>!item.web);
    if(codeRequests.length&&!await confirmRead?.({requests:codeRequests.map(item=>item.args),round,inputChars:JSON.stringify(current.messages).length}))throw new DOMException('Дополнительный платный запрос после чтения кода не подтверждён','AbortError');
    throwIfAborted(signal);
    const results=[];
    let searched=false;
    for(const {call,args,web} of requests){
      if(web){const text=searched?'[Поиск уже выполнен в этом ходу]':await webSearch(args.query);searched=true;results.push({role:'tool',tool_call_id:call.id,content:text});continue;}
      if(args.listing){
        let page;
        if(!args.attachmentName){const rows=refs.slice(args.offset,args.offset+args.limit).map(ref=>({attachmentName:ref.name,codePath:ref.codePath,...ref.codeIndex}));page={rows,next:args.offset+rows.length<refs.length?args.offset+rows.length:null};}
        else{const ref=refs.find(ref=>ref.name===args.attachmentName);page=ref?await files.codePage(ref,{offset:args.offset,limit:args.limit,signal}):{error:'Вложение не найдено; сначала перечислите вложения'};}
        results.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(page)});continue;
      }
      let found=null;
      for(const ref of refs){const result=await files.codeLines(ref,args.path,args.startLine,args.endLine,{signal,maxChars:40000});if(result.found!==false&&result.text){found=result;break;}}
      results.push({role:'tool',tool_call_id:call.id,content:found?`Файл ${args.path}, строки ${args.startLine}–${args.endLine}:\n${found.text}${found.partial?'\n[Диапазон превысил 40000 символов; запросите меньше строк.]':''}`:'Файл/диапазон не найден в текущих вложениях. Уточните точный путь; не выдумывайте код.'});
    }
    const next={...current,messages:[...current.messages,{role:'assistant',content:content||null,tool_calls:[...calls.values()]},...results]};
    if(searched){next.tools=(next.tools||[]).filter(t=>t.function?.name!=='web_search');if(!next.tools.length){delete next.tools;delete next.tool_choice;}}
    const limit=getChatPolicy(current)?.limit;if(limit)next.max_tokens=Math.min(next.max_tokens,Math.max(1,limit-requestTokenBound(next)));
    current=transferFullPass(current,next);
  }
}
