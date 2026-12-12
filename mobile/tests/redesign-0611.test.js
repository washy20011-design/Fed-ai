import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shortEffort,assistantLabel} from '../www/js/ui.js';
import {smartChatMessages,LIGHT_CHAT_SYSTEM} from '../www/js/smart-context.js';
import {textTokenBound,requestTokenBound} from '../www/js/api-budget.js';
test('compact effort display never changes provider IDs or persisted preference',()=>{
 for(const [value,label] of Object.entries({none:'выкл',minimal:'низк',low:'низк',medium:'сред',high:'выс',xhigh:'выс',max:'выс'}))assert.equal(shortEffort(value),label);
 assert.match(assistantLabel({model:'opus-4.8',effort:'none'}),/\/выкл$/);
});
test('linked conversation keeps instruction<=200 and separate data summary<=800, with current question whole',()=>{
 const current={role:'user',content:'Продолжи разбор кода выше'},p=smartChatMessages([{role:'user',content:'old'},{role:'assistant',content:'old answer'},current],{system:LIGHT_CHAT_SYSTEM+'x'.repeat(2000),summary:'old memory '.repeat(500)});
 assert.equal(p.messages[0].role,'system');assert.ok(textTokenBound(p.messages[0].content)<=200);assert.equal(p.messages[1].role,'user');assert.ok(textTokenBound(p.messages[1].content)<=800);assert.equal(p.messages.at(-1).content,current.content);assert.ok(requestTokenBound(p)<=12000);
});
