import './fixtures/canvas-unit-stub.js';
import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDB} from 'idb';
import {restoreMessageImages,getCachedImageBlob,backfillChatTokens,ensureChatTokenStats,recordChatTokenUsage} from '../www/js/store.js';
import {imageTokenCost} from '../www/js/vision-data.js';
import {estimateContextTokens} from '../www/js/context-memory.js';
import {estimateWindowTokens} from '../www/js/token-metrics.js';
import {buildChatPayload,estimateTokenUsage,createMeteredPool} from '../www/js/llm.js';
import {parseMarkdown} from '../www/js/markdown.js';
const jpeg='data:image/jpeg;base64,'+btoa('\xff\xd8\xff'+'A'.repeat(300000)+'\xff\xd9');
test('v1 legacy full-base64 settings sidecar migrates losslessly to Blob, no full dataUrl restored into history',async()=>{
 const db=await openDB('fed-ai-gateway-settings',1,{upgrade(db){db.createObjectStore('settings');db.createObjectStore('deviceKeys');}});
 await db.put('settings',[{id:'image',name:'photo.jpg',dataUrl:jpeg}],'vision-message:migration:chat:message');db.close();
 const message={id:'message',chatId:'chat',attachments:[{id:'image',kind:'image',dataUrl:jpeg}]};await restoreMessageImages('migration',message);assert.equal(message.attachments[0].dataUrl,undefined);assert.equal(message.attachments[0].tokenCost,900);
 const latest=await openDB('fed-ai-gateway-settings',2),items=await latest.get('settings','vision-message:migration:chat:message');assert.ok(items[0].blob instanceof Blob);assert.equal(items[0].dataUrl,undefined);assert.equal((await items[0].blob.arrayBuffer()).byteLength,300005);assert.equal((await getCachedImageBlob('migration',message.attachments[0])).size,300005);assert.equal(await getCachedImageBlob('other',message.attachments[0]),null);latest.close();
});
test('all estimators ignore250k–400k image URLs and thumbnail fields; image cost is1200 and never above1500',()=>{
 for(const length of [250000,400000]){
  const url='data:image/jpeg;base64,'+'a'.repeat(length),m={role:'user',content:'Фото',attachments:[{isImage:true,dataUrl:url,previewDataUrl:url,tokenCost:1200}]};
  assert.ok(estimateContextTokens(m)<1500);assert.ok(estimateTokenUsage({messages:[{role:'user',content:[{type:'image_url',image_url:{url}}]}]}).total_tokens===900);
  assert.equal(estimateWindowTokens([{content:[{type:'image_url',image_url:{url}}]}]),904);
  assert.ok(estimateContextTokens({content:'test '+url})<100);
 }
 assert.equal(imageTokenCost({tokenCost:9999}),1500);assert.equal(imageTokenCost({}),900);
});
test('anomalous one-photo API total remains raw for quota; display alone uses marked local estimate, persisted without fake billing',async()=>{
 const p=await buildChatPayload({model:'gpt-6-astra',smartChat:true,optimizeForApi:true,effort:'low',messages:[{role:'user',content:'Что на фото?',attachments:[{isImage:true,dataUrl:jpeg}]}]});let receipt,summary;
 const metered=createMeteredPool({quota:{begin:async()=>({id:'usage-ticket'}),record:async(t,n)=>{receipt=n;return{tokens:n,bypass:false};}},async *stream(){yield{type:'text',text:'На фото море.'};yield{type:'usage',usage:{prompt_tokens:132000,completion_tokens:595,total_tokens:132595}};yield{type:'done'};}},{onAccounting:s=>summary=s});
 for await(const event of metered.stream(p)){}
 assert.equal(receipt,132595);assert.equal(summary.usage.total_tokens,132595);assert.equal(summary.displayEstimated,false);assert.equal(summary.displayTotalTokens,132595);assert.ok(!summary.usageWarning);
 const stats=await recordChatTokenUsage('accounting','chat',summary);assert.equal(stats.chatTokensSpent,summary.userChargedTokens);assert.equal(stats.rawChatTokensSpent,132595);assert.equal(stats.tokenSpendEstimated,false);
});
test('ordinary valid API usage is not capped, and historical suspect display is reconciled once with raw total retained',async()=>{
 const messages=[{role:'user',content:'Что на фото?',attachments:[{kind:'image',dataUrl:jpeg,tokenCost:1200}]},{role:'assistant',content:'Море.',usage:{total_tokens:132595}}];
 const seed=backfillChatTokens(messages);assert.equal(seed.chatTokensSpent,132595);assert.equal(seed.rawChatTokensSpent,132595);
 const db=await openDB('fed-ai-gateway-settings',2);await db.put('settings',{chatTokensSpent:132595,tokenSpendEstimated:false},'chat-stats:reconcile:chat');db.close();
 const stats=await ensureChatTokenStats('reconcile','chat',seed),again=await ensureChatTokenStats('reconcile','chat',seed);assert.equal(stats.chatTokensSpent,seed.chatTokensSpent);assert.equal(again.chatTokensSpent,seed.chatTokensSpent);assert.equal(stats.rawChatTokensSpent,132595);
 messages[1].usage.total_tokens=19000;assert.equal(backfillChatTokens(messages).chatTokensSpent,19000);
});
test('Markdown only strikes exact double tildes; temperatures, salinity, escaped text/code/links/table remain normal',()=>{
 const source='(в среднем от 27°C до ~2°C). Солёность наибольшая в тропиках (~36–37‰)';assert.ok(!parseMarkdown(source).includes('<del>'));assert.ok(parseMarkdown(source).includes('~2°C'));
 assert.match(parseMarkdown('~~текст **жирный**~~'),/<del>текст <strong>жирный<\/strong><\/del>/);
 for(const s of ['~одна~','до ~2°C и ~36%','prefix ~~~три~~~ suffix','prefix ~~~~четыре~~~~ suffix','`~~код~~`','\\~~буквально~~'])assert.ok(!parseMarkdown(s).includes('<del>'),s);
 assert.match(parseMarkdown('| A | B |\n|---|---|\n| ~2 | ~~да~~ |'),/<table>/);assert.match(parseMarkdown('[~text](https://example.com/~user)'),/href="https:\/\/example.com\/~user"/);
});
