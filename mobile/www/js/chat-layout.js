// Resize-driven clearance for the absolute header/token card. No scroll handler,
// per-frame animation loop or measured writes in the message streaming path.
export function mountChatClearance(){
 const page=document.getElementById('chatPage'),messages=document.getElementById('messages'),tokens=document.getElementById('tokenStrip'),header=document.querySelector('#chatScreen>.topwrap');
 let disposed=false,frame=0,last='';
 const previous=page?.style.getPropertyValue('--chat-top-clearance')||'';
 function measure(){
  frame=0;if(disposed||!page||!messages)return;
  const viewport=messages.getBoundingClientRect();if(!viewport.width||!viewport.height)return;
  let bottom=viewport.top;
  for(const node of [header]){if(!node)continue;const rect=node.getBoundingClientRect();if(rect.width&&rect.height&&getComputedStyle(node).visibility!=='hidden')bottom=Math.max(bottom,rect.bottom);}
  const value=Math.max(0,Math.ceil(bottom-viewport.top+20))+'px';
  if(value!==last){page.style.setProperty('--chat-top-clearance',value);last=value;}
 }
 function queue(){if(!disposed&&!frame)frame=requestAnimationFrame(measure);}
 const observer=typeof ResizeObserver==='function'?new ResizeObserver(queue):null;
 for(const node of [header,messages])if(node)observer?.observe(node);
 window.addEventListener('resize',queue,{passive:true});window.addEventListener('klee-mode-change',queue);
 document.fonts?.ready.then(queue).catch(()=>{});queue();
 return {refresh:queue,dispose(){disposed=true;cancelAnimationFrame(frame);observer?.disconnect();window.removeEventListener('resize',queue);window.removeEventListener('klee-mode-change',queue);if(page){if(previous)page.style.setProperty('--chat-top-clearance',previous);else page.style.removeProperty('--chat-top-clearance');}}};
}
