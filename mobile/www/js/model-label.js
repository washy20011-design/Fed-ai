// Measure only on text/slot changes. No idle RAF or per-token layout reads.
export function mountModelLabel(){
 const label=document.getElementById('modelLabel'),slot=document.getElementById('modelSlot');if(!label||!slot)return {dispose(){}};
 let frame=0,disposed=false;const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
 function fit(){frame=0;if(disposed||!label.getClientRects().length)return;label.style.fontSize='12px';label.title=label.textContent||'';}
 function queue(){if(!frame&&!disposed)frame=requestAnimationFrame(fit);}
 const resize=typeof ResizeObserver==='function'?new ResizeObserver(queue):null;resize?.observe(slot);window.addEventListener('resize',queue,{passive:true});const text=new MutationObserver(queue);text.observe(label,{childList:true,characterData:true,subtree:true});const visibility=new MutationObserver(queue);visibility.observe(slot,{attributes:true,attributeFilter:['class']});void document.fonts?.ready.then(queue);queue();
 return {dispose(){disposed=true;cancelAnimationFrame(frame);resize?.disconnect();window.removeEventListener('resize',queue);text.disconnect();visibility.disconnect();}};
}
