import {Capacitor,registerPlugin} from '@capacitor/core';
const NativeGlass=registerPlugin('FedGlass');
export function composerLensBounds(node,{blocked=false}={}){
 if(!node||blocked||document.hidden)return {enabled:false};
 const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
 if(!rect.width||!rect.height||style.display==='none'||style.visibility==='hidden'||rect.bottom<0||rect.top>innerHeight)return {enabled:false};
 return {enabled:true,left:rect.left,top:rect.top,width:rect.width,height:rect.height,radius:parseFloat(style.borderTopLeftRadius)||28,viewport:innerWidth};
}
/** One native outer-edge lens follows Composer or the open model wheel; no second webview,
 * DOM clone, screen permission, uploaded screenshot, or touch interception. */
export function mountNativeComposerGlass({native=Capacitor.isNativePlatform(),plugin=NativeGlass}={}){
 if(!native)return {dispose(){}};
 const node=document.getElementById('composer'),stack=document.getElementById('composerStack');
 if(!node||!stack)return {dispose(){}};
 let disposed=false,listener,timer,observer,busy=false,last='',failed=false,supported=false,target=node;
 function clear(){for(const n of [node,document.getElementById('modelWheel')])if(n&&(n.classList.contains('native-gpu-glass')||n.dataset.nativeGlass)){n.classList.remove('native-gpu-glass');delete n.dataset.nativeGlass;}}
 function state(event){if(disposed)return;const active=event.active===true;clear();target.classList.toggle('native-gpu-glass',active);target.dataset.nativeGlass=active?'gpu-edge':'css';if(['capture-failed','draw-failed','initialization-failed'].includes(event.reason)){failed=true;clearInterval(timer);clear();}}
 async function sync(){
  if(disposed||failed||busy||!supported)return;
  const wheel=document.querySelector('#modelWheel.is-open');
  const next=wheel||node;if(next!==target){clear();target=next;}
  const transitioning=!!wheel?.getAnimations?.().some(a=>a.playState==='running');
  const blocked=!wheel||wheel.classList.contains('is-morphing')||document.body.classList.contains('drawer-open')||transitioning||stack.classList.contains('voice-is-open')||stack.classList.contains('depth-is-open')||!!document.querySelector('#depthPopover.is-open,#voicePanel.is-open,.layer.open,#sidebar.open,#admin.open')||!node.closest('#chatScreen')||document.getElementById('chatScreen')?.hidden;
  const bounds=composerLensBounds(target,{blocked}),key=target.id+JSON.stringify(bounds);
  if(!bounds.enabled)clear();
  if(last===key)return;
  busy=true;last=key;
  try{const result=await plugin.surface(bounds);if(result?.active&&bounds.enabled)state({active:true});}catch{failed=true;clearInterval(timer);clear();}finally{busy=false;}
 }
 function visibility(){last='';void sync();}
 void(async()=>{
  try{
   const capabilities=await plugin.capabilities();
   if(disposed||!capabilities.supported)return;
   supported=true;listener=await plugin.addListener('glassState',event=>{state(event);if(event.reason==='paused'||event.reason==='not-visible')last='';});
   if(disposed){await listener.remove();return;}
   document.addEventListener('visibilitychange',visibility);window.addEventListener('resize',visibility,{passive:true});
   observer=new MutationObserver(()=>void sync());for(const n of [document.body,stack,document.getElementById('modelWheel'),document.getElementById('sidebar'),...document.querySelectorAll('.layer')].filter(Boolean))observer.observe(n,{attributes:true,attributeFilter:['class']});
   document.addEventListener('transitionend',visibility);window.addEventListener('klee-drawer',visibility);await sync();
  }catch{clear();}
 })();
 return {dispose(){if(disposed)return;disposed=true;observer?.disconnect();clearInterval(timer);document.removeEventListener('transitionend',visibility);window.removeEventListener('klee-drawer',visibility);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('resize',visibility);void listener?.remove();clear();void plugin.stop().catch(()=>{});}};
}
