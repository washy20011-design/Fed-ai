// Small, dependency-free fence scanner. Export engines and widgets are not imported here.
export function splitQuizBlocks(text,{streaming=false}={}){
 text=String(text??'');const blocks=[];let position=0,plain=0;
 while(position<text.length){const end=text.indexOf('\n',position),line=text.slice(position,end<0?text.length:end).replace(/\r$/,'');const open=/^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
  if(!open){position=end<0?text.length:end+1;continue;}const marker=open[1],quiz=open[2].trim()==='klee-quiz';let cursor=end<0?text.length:end+1,close=-1,after=text.length;
  while(cursor<text.length){const next=text.indexOf('\n',cursor),row=text.slice(cursor,next<0?text.length:next).replace(/\r$/,'');if(new RegExp('^ {0,3}'+marker[0]+'{'+marker.length+',}\\s*$').test(row)){close=cursor;after=next<0?text.length:next+1;break;}cursor=next<0?text.length:next+1;}
  if(quiz){if(position>plain)blocks.push({type:'markdown',text:text.slice(plain,position)});blocks.push({type:close<0&&streaming?'pending':'quiz',text:text.slice(end<0?text.length:end+1,close<0?text.length:close),closed:close>=0});plain=after;}
  position=after;if(close<0)break;
 }
 if(plain<text.length)blocks.push({type:'markdown',text:text.slice(plain)});return blocks.length?blocks:[{type:'markdown',text}];
}
export function richResponseInstruction(question=''){
 if(!/вопрос|тест|квиз|опрос|провер.{0,15}знан|quiz|poll|таблиц|расписан|смет[ау]|word|excel|csv|docx|xlsx|table|spreadsheet/iu.test(question))return '';
 return 'Если просят вопросы, тест, квиз, опрос или проверку знаний, выдай блок ```klee-quiz с валидным JSON: {"title":"Название","mode":"quiz или poll","questions":[{"id":1,"type":"single или multi или open","question":"Вопрос","options":["A","B"],"correct":[0],"hint":"Подсказка","explanation":"Пояснение"}]}. От 1 до 15 вопросов на языке пользователя; у open correct — строка, у single/multi — индексы с нуля; poll не оценивается. Для таблиц и файлов Word/Excel/CSV строй полную Markdown-таблицу или структурированный документ с таблицами, не отказывай из-за формата файла. Кратко напомни: таблицу можно скачать кнопкой над ней, весь ответ — в Word через ⋮.';
}
