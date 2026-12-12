// One event-driven popover; never measures layout in the streaming message path.
export function mountTokenPopover(){
 const button=document.getElementById('btnTokens'),card=document.getElementById('tokenStrip');if(!button||!card)return {close(){},dispose(){}};
 let opened=false,closingTimer;
 function close(){const wasOpen=opened;opened=false;clearTimeout(closingTimer);if(wasOpen){card.classList.add('tokens-closing');closingTimer=setTimeout(()=>card.classList.remove('tokens-closing'),340);}card.classList.remove('tokens-open');card.inert=true;card.setAttribute('aria-hidden','true');button.setAttribute('aria-expanded','false');}
 function toggle(){if(opened){close();return;}opened=true;clearTimeout(closingTimer);card.classList.remove('tokens-closing');card.inert=false;card.setAttribute('aria-hidden','false');card.classList.add('tokens-open');button.setAttribute('aria-expanded','true');}
 function outside(e){if(opened&&!card.contains(e.target)&&!button.contains(e.target))close();}
 function keys(e){if(opened&&e.key==='Escape'){close();button.focus({preventScroll:true});}}
 button.addEventListener('click',toggle);card.addEventListener('click',close);document.addEventListener('pointerdown',outside,{passive:true});document.addEventListener('keydown',keys);window.addEventListener('klee-overlay',close);window.addEventListener('klee-mode-change',close);close();
 return {close,dispose(){close();clearTimeout(closingTimer);card.classList.remove('tokens-closing');button.removeEventListener('click',toggle);card.removeEventListener('click',close);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',keys);window.removeEventListener('klee-overlay',close);window.removeEventListener('klee-mode-change',close);}};
}
