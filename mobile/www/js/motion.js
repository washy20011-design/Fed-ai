// Motion is scoped to navigation surfaces; streaming messages are never observed.
const SPRING='cubic-bezier(.22,1.12,.36,1)';
const running=new WeakMap();
export function animateNavigation(node,{back=false,duration=340}={}){
 if(!node||globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches||!node.animate)return null;
 running.get(node)?.cancel();
 const animation=node.animate([{opacity:0,transform:`translate3d(${back?-14:20}px,6px,0) scale(.99)`},{opacity:1,transform:'translate3d(0,0,0) scale(1)'}],{duration,easing:SPRING});
 running.set(node,animation);const clear=()=>{if(running.get(node)===animation)running.delete(node);};animation.onfinish=clear;animation.oncancel=clear;return animation;
}
export function mountMotion(){
 const media=matchMedia('(prefers-reduced-motion: reduce)'),active=new Set();let disposed=false;
 function play(node,options){if(disposed||!node?.isConnected||media.matches)return;const a=animateNavigation(node,options);if(a){active.add(a);a.finished.catch(()=>{}).finally(()=>active.delete(a));}}
 const panels=['sidebar','studio','admin','depthPopover','layerModel','layerAttach','layerServices','layerPlans','layerSettings','layerAccountPicker'];
 const observers=new Map(),known=new WeakMap();
 function watch(node){if(known.has(node))return;const shown=()=>!node.hidden&&!node.classList.contains('hidden')&&(node.classList.contains('open')||node.id==='depthPopover'&&node.classList.contains('on'));known.set(node,shown());const o=new MutationObserver(()=>{const next=shown(),before=known.get(node);known.set(node,next);if(next&&!before){const target=node.id==='sidebar'?node.querySelector('.side-scroll'):node.querySelector('.sheet-body')||node.querySelector('.studio-body')||node;if(node.id!=='depthPopover')play(target,{duration:360});}});o.observe(node,{attributes:true,attributeFilter:['class','hidden']});observers.set(node,o);}
 for(const id of panels){const node=document.getElementById(id);if(node)watch(node);}
 const added=new MutationObserver(rows=>{for(const row of rows){for(const n of row.addedNodes)if(n.nodeType===1&&n.classList.contains('layer'))watch(n);for(const n of row.removedNodes)if(observers.has(n)&&!n.isConnected){observers.get(n).disconnect();observers.delete(n);known.delete(n);}}});added.observe(document.body,{childList:true});
 function press(e){if(media.matches||e.button>0)return;const n=e.target.closest('button:not(:disabled),.settings-row');if(!n||n.closest('.depth-track,.track,.chatrow')||n.id==='btnSend')return;const a=n.animate?.([{scale:'1'},{scale:'.965',offset:.3},{scale:'1'}],{duration:240,easing:SPRING});if(a){active.add(a);a.finished.catch(()=>{}).finally(()=>active.delete(a));}}
 function stop(){if(media.matches){for(const a of active)a.cancel();active.clear();}}
 document.addEventListener('pointerdown',press,{passive:true});media.addEventListener?.('change',stop);
 return {dispose(){disposed=true;added.disconnect();observers.forEach(o=>o.disconnect());observers.clear();document.removeEventListener('pointerdown',press);media.removeEventListener?.('change',stop);for(const a of active)a.cancel();active.clear();}};
}
