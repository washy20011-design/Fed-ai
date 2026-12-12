import {backDispatcher} from './android.js';
import {DEPTH_LEVELS,normalizeDepth} from './depth.js';

export function mountDepthControl({value='min',onChange,onError=()=>{}}={}){
 const button=document.querySelector('#btnDepth'),panel=document.querySelector('#depthPopover'),track=document.querySelector('#depthTrack'),label=document.querySelector('#depthValue'),thumb=document.querySelector('#depthThumb'),fill=document.querySelector('#depthFill');
 const stack=document.querySelector('#composerStack'),composer=document.querySelector('#composer'),closeButton=document.querySelector('#depthClose');
 panel.hidden=false;panel.inert=true;
 let opened=false;
 let index=DEPTH_LEVELS.indexOf(normalizeDepth(value)),position=index/5,drag=null,busy=false,closed=false;
 function paint(){const percent=position*100;thumb.style.left=`calc(${percent}% + ${14-28*position}px)`;fill.style.width=`calc(${percent}% + ${28-28*position}px)`;label.textContent=DEPTH_LEVELS[index].toUpperCase();track.setAttribute('aria-valuenow',String(index));track.setAttribute('aria-valuetext',label.textContent);panel.dataset.level=String(index);button.title='Глубина ответа: '+label.textContent;}
 function close(){if(drag)cancel({pointerId:drag.id});opened=false;if(composer)composer.inert=false;if(panel.contains(document.activeElement))button.focus({preventScroll:true});panel.classList.remove('is-open');panel.setAttribute('aria-hidden','true');panel.inert=true;stack?.classList.remove('depth-is-open');if(composer)composer.inert=false;button.setAttribute('aria-expanded','false');}
 function vibrate(){try{navigator.vibrate?.(10);}catch{}}
 async function commit(previous){if(index===previous)return;busy=true;track.setAttribute('aria-busy','true');try{await onChange?.(DEPTH_LEVELS[index]);}catch(error){index=previous;position=index/5;paint();onError(error);}finally{busy=false;track.removeAttribute('aria-busy');}}
 function update(clientX){const rect=track.getBoundingClientRect();position=Math.max(0,Math.min(1,(clientX-rect.left-14)/Math.max(1,rect.width-28)));const next=Math.round(position*5);if(next!==index){index=next;vibrate();}paint();}
 function down(event){if(busy||event.button>0)return;event.preventDefault();track.focus({preventScroll:true});drag={id:event.pointerId,previous:index};track.classList.add('dragging');track.setPointerCapture?.(event.pointerId);update(event.clientX);}
 function move(event){if(drag?.id===event.pointerId)update(event.clientX);}
 function up(event){if(drag?.id!==event.pointerId)return;const previous=drag.previous;drag=null;track.classList.remove('dragging');try{track.releasePointerCapture?.(event.pointerId);}catch{}position=index/5;paint();void commit(previous);}
 function cancel(event){if(drag?.id!==event.pointerId)return;index=drag.previous;position=index/5;drag=null;track.classList.remove('dragging');paint();}
 function key(event){if(busy)return;const previous=index;if(['ArrowRight','ArrowUp','PageUp'].includes(event.key))index=Math.min(5,index+1);else if(['ArrowLeft','ArrowDown','PageDown'].includes(event.key))index=Math.max(0,index-1);else if(event.key==='Home')index=0;else if(event.key==='End')index=5;else return;event.preventDefault();position=index/5;paint();if(index!==previous)vibrate();void commit(previous);}
 function toggle(){if(opened){close();return;}opened=true;paint();panel.inert=false;panel.setAttribute('aria-hidden','false');panel.classList.add('is-open');stack?.classList.add('depth-is-open');button.setAttribute('aria-expanded','true');track.focus({preventScroll:true});if(composer)composer.inert=true;}
 function outside(event){if(opened&&!panel.contains(event.target)&&!button.contains(event.target))close();}
 function escape(event){if(event.key==='Escape'&&opened){event.preventDefault();event.stopPropagation();close();button.focus();}}
 const removeBack=backDispatcher.register(()=>{if(!opened)return false;close();return true;},150);
 closeButton?.addEventListener('click',close);
 button.addEventListener('click',toggle);track.addEventListener('pointerdown',down);track.addEventListener('pointermove',move);track.addEventListener('pointerup',up);track.addEventListener('pointercancel',cancel);track.addEventListener('keydown',key);document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true);
 paint();return{setValue(next){if(!drag&&!busy){index=DEPTH_LEVELS.indexOf(normalizeDepth(next));position=index/5;paint();}},close,dispose(){if(closed)return;closed=true;close();removeBack();closeButton?.removeEventListener('click',close);button.removeEventListener('click',toggle);track.removeEventListener('pointerdown',down);track.removeEventListener('pointermove',move);track.removeEventListener('pointerup',up);track.removeEventListener('pointercancel',cancel);track.removeEventListener('keydown',key);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);}};
}
