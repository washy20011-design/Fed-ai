import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {startupStep,startupAsyncStep} from '../www/js/startup-errors.js';
const read=name=>readFile(new URL('../www/'+name,import.meta.url),'utf8');
test('3838 sync and async optional failure isolation returns fallback and continues',async()=>{
 let reached=false;const prior=console.error;console.error=()=>{};
 try{assert.equal(startupStep('synthetic-sync',()=>{throw new Error('synthetic');},42),42);assert.equal(await startupAsyncStep('synthetic-async',async()=>{throw new Error('synthetic');},()=>43),43);startupStep('synthetic-next',()=>{reached=true;});assert.equal(reached,true);}finally{console.error=prior;}
});
test('3838 session transition preserves structural chat DOM and never locks cached screen',async()=>{
 const main=await read('js/main.js');assert.ok(!main.includes("$('#messages').replaceChildren()"));assert.match(main,/function clearChatForAccountChange/);assert.match(main,/node!==welcome/);assert.ok(!main.includes("$('#chatScreen').inert = true"));
});
test('3838 early entry catches main graph failure; production has no fault injection switch',async()=>{
 const html=await read('index.html'),entry=await read('js/entry.js'),diagnostics=await read('js/startup-errors.js');assert.match(html,/src="\.\/js\/entry.js"/);assert.match(entry,/import\('\.\/main.js'\)\.catch/);assert.match(diagnostics,/unhandledrejection/);assert.match(diagnostics,/addEventListener\('error'/);assert.ok(!diagnostics.includes('__KLEE_TEST_FAIL_STEP__'));
});
test('3838 quota validation does not import its own barrel through key-engine',async()=>{assert.ok(!(await read('js/key-engine.js')).includes("from './quota-tracker.js'"));assert.match(await read('js/quota-tracker.js'),/validateUserCharge.*user-charge/);});
