import {Capacitor} from '@capacitor/core';
// Wheel body, central lens and close button share a warm material, with separate optical rims.
// This module owns light/filter variables only, never wheel visibility or open state.
// Floating glass belongs to explicit surfaces, never to their full-width strips.
// The drawer has six additional explicit floating surfaces; its panel stays transparent.
// Never turn messages, token cards, whole panels or sheets into glass.
const TARGET_IDS=Object.freeze(['btnMenu','btnTokens','modeSwitch','kleeModeDrop','chatHeaderActions','sideAvatar','sideProfile','sidePlan','sideNew','sideAdmin','sideSettings','historyCard','depthPopover','voicePanel','modelWheel','modelWheelFrame','modelWheelClose','modelWheelThumb','quickActions']);
const NS='http://www.w3.org/2000/svg';
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
function svgNode(name,attributes={}){const node=document.createElementNS(NS,name);for(const [key,value] of Object.entries(attributes))node.setAttribute(key,String(value));return node;}
function roundedDistance(x,y,w,h,r){const qx=Math.abs(x-w/2)-(w/2-r),qy=Math.abs(y-h/2)-(h/2-r);return Math.hypot(Math.max(qx,0),Math.max(qy,0))+Math.min(Math.max(qx,qy),0)-r;}
export function createGlassMap(width,height,radius=20){
 const w=Math.max(1,Math.round(width)),h=Math.max(1,Math.round(height)),r=Math.min(radius,w/2,h/2);
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;canvas.hidden=true;
 const context=canvas.getContext('2d');if(!context)return null;
 const pixels=context.createImageData(w,h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const p=(y*w+x)*4;
  // Fully opaque neutral normal: no lens displacement in the interior.
  if(x>=r+10&&x<w-r-10&&y>=10&&y<h-10){pixels.data[p]=128;pixels.data[p+1]=128;pixels.data[p+2]=128;pixels.data[p+3]=255;continue;}
  const d=-roundedDistance(x+.5,y+.5,w,h,r);
  pixels.data[p]=128;pixels.data[p+1]=128;pixels.data[p+2]=128;pixels.data[p+3]=255;
  if(d<0||d>10)continue;
  const gx=roundedDistance(x+1,y+.5,w,h,r)-roundedDistance(x,y+.5,w,h,r),gy=roundedDistance(x+.5,y+1,w,h,r)-roundedDistance(x+.5,y,w,h,r),length=Math.hypot(gx,gy)||1;
  const bevel=Math.sin(Math.PI*clamp(d/10,0,1))*.9;
  pixels.data[p]=Math.round(128+gx/length*127*bevel);pixels.data[p+1]=Math.round(128+gy/length*127*bevel);pixels.data[p+3]=255;
 }
 context.putImageData(pixels,0,0);return {canvas,url:canvas.toDataURL('image/png'),width:w,height:h};
}
export function mountLiquidGlass({refraction=true,settingsOnly=false}={}){
 const targets=[...new Set([...(settingsOnly?[]:TARGET_IDS.map(id=>document.getElementById(id)).filter(Boolean)),...document.querySelectorAll('[data-settings-glass]')])];
 const nativeLens=null; // Composer uses only a static CSS glass surface (2828).
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let disposed=false,frame=0,resizeFrame=0,last=0,deadline=0,lastGamma=null,lastBeta=null,tx=50,ty=25,x=50,y=25,visible=document.visibilityState!=='hidden';
 const svg=svgNode('svg',{'aria-hidden':'true',width:0,height:0});svg.id=settingsOnly?'klee-settings-optics':'klee-liquid-optics';svg.style.cssText='position:fixed;width:0;height:0;pointer-events:none;overflow:hidden';
 const defs=svgNode('defs');svg.append(defs);document.body.append(svg);
 // Android WebView may parse url() but drop the WHOLE backdrop chain.
 // Keep native blur on the known-safe GPU path; never equate CSS.supports to a render test.
 const filterSupport=refraction&&!Capacitor.isNativePlatform()&&typeof CSS!=='undefined'&&(CSS.supports?.('backdrop-filter','blur(28px) url("#klee-liquid-refraction")')||CSS.supports?.('-webkit-backdrop-filter','blur(28px) url("#klee-liquid-refraction")'));
 const maps=new Map(),sizes=new Map();
 const screen=settingsOnly?null:document.getElementById('chatScreen'),header=screen?.querySelector('.topwrap'),oldHeaderHeight=screen?.style.getPropertyValue('--klee-header-height')||'';
 function measureHeader(){const height=header?.getBoundingClientRect().height;if(screen&&height)screen.style.setProperty('--klee-header-height',Math.ceil(height)+'px');}
 function filterFor(target,index){
  const rect=target.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const w=target.offsetWidth||Math.round(rect.width),h=target.offsetHeight||Math.round(rect.height),radius=Math.min(parseFloat(getComputedStyle(target).borderTopLeftRadius)||Math.min(w,h)/2,w/2,h/2),key=w+'x'+h+'r'+radius;if(sizes.get(target)===key)return;
  sizes.set(target,key);maps.get(target)?.filter.remove();maps.get(target)?.canvas.remove();
  const compact=['btnMenu','btnTokens','modeSwitch','kleeModeDrop','chatHeaderActions','modelWheelClose','settingsBack','settingsInfo'].includes(target.id)&&w<=400&&h<=240&&!target.closest('#chatList,#messages,.settings-page');
  if(!filterSupport||!compact){target.style.removeProperty('--glass-refraction');target.dataset.glassOptics='blur';return;}
  try{
   const map=createGlassMap(w,h,radius);if(!map)return;
   const id=index===0&&!settingsOnly?'klee-liquid-refraction':'klee-liquid-refraction-'+target.id;
   const filter=svgNode('filter',{id,x:0,y:0,width:w,height:h,filterUnits:'userSpaceOnUse','color-interpolation-filters':'sRGB'});
   filter.append(svgNode('feFlood',{'flood-color':'rgb(128,128,128)',result:'neutral'}),svgNode('feImage',{href:map.url,x:0,y:0,width:w,height:h,preserveAspectRatio:'none',result:'bevel'}),svgNode('feComposite',{in:'bevel',in2:'neutral',operator:'over',result:'normals'}));
   // One neutral RGB displacement, not chromatic screen blending: preserve
   // source colors and alpha, bend only the 10px bevel. Foreground DOM is
   // never filtered; this filter belongs exclusively to backdrop-filter.
   filter.append(svgNode('feDisplacementMap',{in:'SourceGraphic',in2:'normals',scale:22,xChannelSelector:'R',yChannelSelector:'G'}));
   defs.append(filter);map.canvas.dataset.glassMap=target.id;document.body.append(map.canvas);maps.set(target,{filter,canvas:map.canvas});target.style.setProperty('--glass-refraction',`url("#${id}")`);target.dataset.glassOptics='refraction';
  }catch{target.style.removeProperty('--glass-refraction');target.dataset.glassOptics='blur';}
 }
 function resize(){resizeFrame=0;if(disposed)return;targets.forEach(filterFor);measureHeader();updateDrop(false);}
 function queueResize(){if(!resizeFrame&&!disposed)resizeFrame=requestAnimationFrame(resize);}
 function paint(){if(document.body.classList.contains('drawer-open'))return;const active=[];for(const target of targets){
  const layer=target.closest('.layer');if(layer&&!layer.classList.contains('open'))continue;
  if(target.closest('#sidebar')&&!document.getElementById('sidebar')?.classList.contains('open'))continue;
  if(['modelWheel','modelWheelFrame','modelWheelClose','modelWheelThumb'].includes(target.id)&&!document.getElementById('modelWheel')?.classList.contains('is-open'))continue;
  if(['voicePanel','depthPopover','quickActions'].includes(target.id)&&!target.classList.contains('is-open'))continue;
  const rect=target.getBoundingClientRect();if(!rect.width||!rect.height||rect.bottom<0||rect.top>innerHeight||rect.right<0||rect.left>innerWidth)continue;
  const style=getComputedStyle(target);if(style.visibility==='hidden'||style.display==='none')continue;active.push(target);
 }const sx=x.toFixed(2)+'%',sy=y.toFixed(2)+'%';for(const target of active){if(target.style.getPropertyValue('--glass-light-x')!==sx)target.style.setProperty('--glass-light-x',sx);if(target.style.getPropertyValue('--glass-light-y')!==sy)target.style.setProperty('--glass-light-y',sy);}}

 function animate(time){frame=0;if(disposed||!visible||reduced.matches||document.body.classList.contains('glass-overlay-active'))return;const delta=Math.min(64,time-(last||time-16));last=time;const k=1-Math.exp(-delta/90);x+=(tx-x)*k;y+=(ty-y)*k;paint();if(time<deadline&&Math.abs(tx-x)+Math.abs(ty-y)>.08)frame=requestAnimationFrame(animate);else last=0;}
 function aim(nx,ny){if(reduced.matches){cancelAnimationFrame(frame);frame=0;last=0;x=50;y=25;paint();return;}if(!visible||document.body.classList.contains('glass-overlay-active'))return;deadline=performance.now()+120;tx=clamp(nx,0,100);ty=clamp(ny,0,100);if(!frame)frame=requestAnimationFrame(animate);}
 function pointer(event){if(event.type==='pointermove'&&!event.buttons&&event.pointerType!=='touch')return;aim(event.clientX/Math.max(1,innerWidth)*100,event.clientY/Math.max(1,innerHeight)*100);}
 function touch(event){const point=event.touches[0];if(point)pointer(point);}
 function orientation(event){if(!Number.isFinite(event.gamma)||!Number.isFinite(event.beta))return;if(lastGamma!==null&&Math.abs(event.gamma-lastGamma)<=.4&&Math.abs(event.beta-lastBeta)<=.4)return;lastGamma=event.gamma;lastBeta=event.beta;aim(50+clamp(event.gamma,-40,40),35+clamp(event.beta-30,-35,55));}
 const switcher=settingsOnly?null:document.getElementById('modeSwitch'),drop=switcher?.querySelector('.klee-glass-drop');let activeTab=null;
 function updateDrop(animateChange=true){
  if(!switcher||!drop)return;const active=switcher.querySelector('button.on:not([hidden]):not(.hidden)');if(!active){drop.hidden=true;return;}drop.hidden=false;
  const left=active.offsetLeft,top=active.offsetTop,width=active.offsetWidth,height=active.offsetHeight;if(!width)return;
  const changed=activeTab!==null&&activeTab!==active;activeTab=active;
  drop.style.setProperty('--drop-x',left+'px');drop.style.top=top+'px';drop.style.width=width+'px';drop.style.height=height+'px';
  if(changed)queueResize();
  for(const tab of switcher.querySelectorAll('[role=tab]'))tab.setAttribute('aria-selected',String(tab===active));
  if(changed&&animateChange&&!reduced.matches){drop.getAnimations?.().forEach(animation=>animation.cancel());drop.animate?.([{scale:'1 1'},{scale:'1.15 .90',offset:.42},{scale:'1 1'}],{duration:480,easing:'cubic-bezier(0.34,1.56,0.64,1)'});}
 }
 const mutations=typeof MutationObserver==='function'&&switcher?new MutationObserver(()=>{updateDrop();queueResize();}):null;
 if(mutations)for(const tab of switcher.querySelectorAll('button'))mutations.observe(tab,{attributes:true,attributeFilter:['class','hidden']});
 const observer=typeof ResizeObserver==='function'?new ResizeObserver(queueResize):null;
 if(header)observer?.observe(header);
 for(const target of targets){target.classList.add('klee-liquid-glass');target.dataset.glassOptics='blur';observer?.observe(target);}
 function visibility(){visible=document.visibilityState!=='hidden';if(!visible){cancelAnimationFrame(frame);frame=0;last=0;}else{queueResize();aim(tx,ty);}}
 function drawer(){if(document.body.classList.contains('drawer-open')){cancelAnimationFrame(frame);frame=0;last=0;}}
 function motion(){cancelAnimationFrame(frame);frame=0;last=0;if(reduced.matches){x=50;y=25;paint();}else aim(tx,ty);}
 document.addEventListener('pointerdown',pointer,{passive:true});document.addEventListener('pointermove',pointer,{passive:true});document.addEventListener('touchmove',touch,{passive:true});
 // No permission prompt: browsers requiring explicit sensor consent retain touch lighting.
 window.addEventListener('deviceorientation',orientation,{passive:true});window.addEventListener('resize',queueResize,{passive:true});document.addEventListener('visibilitychange',visibility);reduced.addEventListener?.('change',motion);
 const overlayObserver=!settingsOnly&&typeof MutationObserver==='function'?new MutationObserver(overlayState):null;
 function overlayState(){if(settingsOnly)return;const modal=!!document.querySelector('.layer.show,.layer.open,#admin.open'),wheel=!!document.querySelector('#modelWheel.is-open'),active=modal||wheel||document.body.classList.contains('drawer-open');for(const [name,on]of [['modal-glass-active',modal],['wheel-glass-active',wheel],['glass-overlay-active',active]])if(document.body.classList.contains(name)!==on)document.body.classList.toggle(name,on);if(active){cancelAnimationFrame(frame);frame=0;last=0;}}
 for(const node of document.querySelectorAll('.layer,#sidebar,#modelWheel,#admin,#studio'))overlayObserver?.observe(node,{attributes:true,attributeFilter:['class']});
 window.addEventListener('klee-drawer',overlayState);window.addEventListener('klee-overlay',overlayState);overlayState();
 window.addEventListener('klee-drawer',drawer);paint();queueResize();
 return {refresh:queueResize,dispose(){if(disposed)return;disposed=true;overlayObserver?.disconnect();window.removeEventListener('klee-drawer',overlayState);window.removeEventListener('klee-overlay',overlayState);if(!settingsOnly)document.body.classList.remove('glass-overlay-active','modal-glass-active','wheel-glass-active');nativeLens?.dispose();window.removeEventListener('klee-drawer',drawer);cancelAnimationFrame(frame);cancelAnimationFrame(resizeFrame);observer?.disconnect();mutations?.disconnect();document.removeEventListener('pointerdown',pointer);document.removeEventListener('pointermove',pointer);document.removeEventListener('touchmove',touch);window.removeEventListener('deviceorientation',orientation);window.removeEventListener('resize',queueResize);document.removeEventListener('visibilitychange',visibility);reduced.removeEventListener?.('change',motion);for(const target of targets){for(const property of ['--glass-refraction','--glass-light-x','--glass-light-y'])target.style.removeProperty(property);delete target.dataset.glassOptics;}for(const value of maps.values())value.canvas.remove();if(screen){if(oldHeaderHeight)screen.style.setProperty('--klee-header-height',oldHeaderHeight);else screen.style.removeProperty('--klee-header-height');}svg.remove();}};
}
