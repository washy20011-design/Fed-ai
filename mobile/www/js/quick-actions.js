import {Haptics,ImpactStyle} from '@capacitor/haptics';
import {positionAttachmentMenu} from './ui.js';
// One pointer owner: hold opens once, drag previews, release activates once.
export function mountQuickActions({openMenu,haptics=()=>true}){
 const plus=document.getElementById('btnPlus'),layer=document.getElementById('layerAttach');document.getElementById('quickActions')?.remove();if(!plus||!layer)return {dispose(){}};
 let timer,pointer=null,suppress=0,hovered=null,lastPulse=0;
 function pulse(){if(!haptics()||performance.now()-lastPulse<45)return;lastPulse=performance.now();if(!navigator.vibrate?.(8))void Haptics.impact({style:ImpactStyle.Light}).catch(()=>{});}
 function highlight(node){if(hovered===node)return;hovered?.classList.remove('is-hovered');hovered=node;hovered?.classList.add('is-hovered');if(hovered)pulse();}
 function clear(){clearTimeout(timer);if(pointer&&plus.hasPointerCapture?.(pointer.id))plus.releasePointerCapture(pointer.id);pointer=null;highlight(null);}
 function down(e){if(e.button!==0||e.isPrimary===false)return;clear();pointer={id:e.pointerId,x:e.clientX,y:e.clientY,held:false};plus.setPointerCapture?.(e.pointerId);timer=setTimeout(()=>{if(!pointer)return;pointer.held=true;suppress=Date.now()+1000;if(!layer.classList.contains('open'))openMenu();pulse();},500);}
 function move(e){if(pointer?.id!==e.pointerId)return;if(!pointer.held){if(Math.hypot(e.clientX-pointer.x,e.clientY-pointer.y)>14){suppress=Date.now()+600;clear();}return;}if(e.cancelable)e.preventDefault();const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('#layerAttach :is(.tile,.row)');highlight(hit&&!hit.disabled?hit:null);}
 function up(e){if(pointer?.id!==e.pointerId)return;const held=pointer.held,action=hovered;if(held)suppress=Date.now()+900;clear();if(held&&action){action.click();if(action.id!=='rowWeb')layer.dispatchEvent(new Event('klee-action-picked'));}}
 function click(e){if(Date.now()<suppress){e.preventDefault();e.stopImmediatePropagation();return;}openMenu();}
 function menu(e){e.preventDefault();}
 function resize(){if(layer.classList.contains('open'))positionAttachmentMenu();}
 plus.onclick=null;plus.addEventListener('pointerdown',down);plus.addEventListener('click',click);plus.addEventListener('contextmenu',menu);document.addEventListener('pointermove',move,{passive:false});document.addEventListener('pointerup',up);document.addEventListener('pointercancel',clear);window.addEventListener('resize',resize);window.visualViewport?.addEventListener('resize',resize);window.visualViewport?.addEventListener('scroll',resize);layer.addEventListener('fed-close',clear);
 return {dispose(){clear();plus.removeEventListener('pointerdown',down);plus.removeEventListener('click',click);plus.removeEventListener('contextmenu',menu);document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',clear);window.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('scroll',resize);layer.removeEventListener('fed-close',clear);}};
}
