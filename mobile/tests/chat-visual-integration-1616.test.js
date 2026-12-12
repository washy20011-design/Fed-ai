import 'fake-indexeddb/auto';import test from 'node:test';import assert from 'node:assert/strict';
import {ChatController} from '../www/js/chat.js';
test('2020 Free rejects four photos before batch recognition or final API request',async()=>{
 const before=globalThis.confirm;globalThis.confirm=()=>true;const sent=[];
 const imageBytes=Buffer.alloc(1024**2,30);imageBytes.set([255,216,255]);imageBytes.set([255,217],imageBytes.length-2);const url='data:image/jpeg;base64,'+imageBytes.toString('base64');
 const files={ensureImageAttachment:async a=>a,resolve:async a=>[{type:'image_url',image_url:{url:a.dataUrl,detail:'high'}}]};
 const controller=new ChatController({repository:{uid:'visual-1616-chat',saveChat:async()=>{},saveMessage:async()=>{}},files,authorize:()=>{},onChange:()=>{},notify:()=>{},pool:{async *stream(p){sent.push(p);yield {type:'text',text:p.messages[0].content.startsWith('Распознай')?'Recognized exercise: two plus two':'Итог: 4'};yield {type:'finish',reason:'stop'};yield {type:'done'};}}});
 try{await assert.rejects(controller.send({text:'Реши',model:'gpt-6-astra',depth:'min',attachments:Array.from({length:4},(_,i)=>({id:'visual-'+i,name:'scan'+i+'.jpg',isImage:true,kind:'image',dataUrl:url,width:1000,height:1000,originalQuality:true}))}),/не более 3 фото/);assert.equal(sent.length,0);}finally{controller.dispose();globalThis.confirm=before;}
});
