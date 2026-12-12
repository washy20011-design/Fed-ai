// A deterministic pixel-free Canvas fixture for legacy accounting/controller unit tests.
// Real dimensions, JPEG quality, decode failure and detail are tested in browser-budget-2020.mjs.
const fallback='data:image/jpeg;base64,'+Buffer.from('\xff\xd8\xff'+'a'.repeat(512)+'\xff\xd9','binary').toString('base64');
globalThis.Image=class{naturalWidth=800;naturalHeight=600;set src(value){this.value=value;if(value)queueMicrotask(()=>this.onload?.());}get src(){return this.value;}};
globalThis.document={createElement(kind){if(kind!=='canvas')throw new Error('Canvas fixture only');return {width:0,height:0,getContext(){return {fillRect(){},drawImage(image){this.image=image;}};},toDataURL(){return fallback;}};}};
