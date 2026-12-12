import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc } from 'firebase/firestore';
import fs from 'node:fs';
import assert from 'node:assert/strict';
process.env.VITE_USE_EMULATORS='true';
const server=await createServer({configFile:false,root:new URL('../www',import.meta.url).pathname,logLevel:'error',server:{host:'0.0.0.0',port:5197,strictPort:true},plugins:[{name:'per-key-emulators',transformIndexHtml(html){return html.replace("connect-src 'self' https:","connect-src 'self' https: http://127.0.0.1:9099 http://127.0.0.1:8082 ws://127.0.0.1:5197");}}]});
let browser,env,page;
try{
 env=await initializeTestEnvironment({projectId:'fed-ai-local-rules-test',firestore:{host:'127.0.0.1',port:8082,rules:fs.readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
 async function privileged(fn){let result;await env.withSecurityRulesDisabled(async ctx=>{result=await fn(ctx.firestore());});return result;}
 await privileged(async db=>{await setDoc(doc(db,'systemConfig/api_gateway'),{version:1,revision:1,baseUrl:'https://legacy-gateway.test/v1',keys:[{id:'a',label:'Legacy One',key:'synthetic-secret-a',enabled:true},{id:'b',label:'Legacy Two',key:'synthetic-secret-b',enabled:true}]});await setDoc(doc(db,'systemConfig/models_routing'),{models:{'gpt-6-sol':{enabled:true,keyId:'b'}},customModels:[],updatedAt:1});});
 await server.listen();browser=await chromium.launch({headless:true,args:['--renderer-process-limit=2']});page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});const errors=[],calls=[];page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
 await page.route('https://**/chat/completions',async route=>{calls.push({url:route.request().url(),auth:route.request().headers().authorization,payload:route.request().postDataJSON()});await route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"Per-key provider answer"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":20}}\n\ndata: [DONE]\n\n'});});
 await page.goto('http://127.0.0.1:5197');assert.equal(await page.title(),'klee');await expect(page.locator('#auth')).toBeVisible();await page.locator('#tabRegister').click();await page.locator('#aName').fill('Provider tester');await page.locator('#aEmail').fill('provider-'+crypto.randomUUID()+'@example.test');await page.locator('#aPassword').fill('Test-'+crypto.randomUUID());await page.locator('#authSubmit').click();await expect(page.locator('#input')).toBeVisible();await expect(page.locator('#tokenStrip')).toContainText('токенов');
 await page.locator('#btnMenu').click();await page.locator('#sideAdminCode').click();await page.locator('#layerAdminCode [name=adminCode]').fill('WA');await page.locator('#layerAdminCode button[type=submit]').click();await expect(page.locator('#admin')).toHaveClass(/open/);
 const admin=page.locator('[data-testid=models-routing]');
 await expect(admin.locator('[data-admin-quick-slot]')).toHaveCount(4);
 const defaults=['grok-4.7','deepseek-v4.1','glm-5.3','qwen-3.7-flash'];
 for(let i=0;i<4;i++)await admin.locator('[data-admin-quick-slot="'+i+'"]').selectOption(defaults[i]);
 await admin.getByRole('button',{name:'Сохранить маршрутизацию',exact:true}).click();await expect(admin.locator('[role=status]')).toContainText('Маршрутизация сохранена');
 assert.deepEqual((await privileged(async db=>(await getDoc(doc(db,'systemConfig/models_routing'))).data())).quickModels,defaults);
 await admin.locator('[data-family=other]').click();await expect(admin.locator('[data-routing-model]')).toHaveCount(13);
 await admin.locator('[name=adminModelSearch]').fill('Kimi K3.1');await expect(admin.locator('[data-routing-model]')).toHaveCount(1);
 await admin.locator('[name=adminModelSearch]').fill('deepseek-v4.1');await expect(admin.locator('[data-routing-model]')).toHaveCount(1);
 await admin.locator('[data-toggle-model="deepseek-v4.1"]').click();await admin.getByRole('button',{name:'Сохранить маршрутизацию',exact:true}).click();await expect(admin.locator('[role=status]')).toContainText('Маршрутизация сохранена');
 await page.locator('#adminClose').click();await page.locator('#btnModel').click();
 await expect.poll(()=>page.locator('#paneQuick [data-model-id]').evaluateAll(ns=>ns.map(n=>n.dataset.modelId))).not.toContain('deepseek-v4.1');
 await page.locator('[data-customize-quick]').click();await expect(page.locator('[data-quick-slot]')).toHaveCount(4);await expect(page.locator('[data-quick-slot="0"] option[value="deepseek-v4.1"]')).toHaveCount(0);
 const slots=['kimi-k3','gpt-6-sol','gemini-3.6-flash','qwen-3.7-flash'];for(let i=0;i<4;i++)await page.locator('[data-quick-slot="'+i+'"]').selectOption(slots[i]);
 await page.getByRole('button',{name:'Сохранить быстрые модели',exact:true}).click();await expect.poll(()=>page.locator('#paneQuick [data-model-id]').evaluateAll(ns=>ns.map(n=>n.dataset.modelId))).toEqual(slots);
 const uid=await page.evaluate(async()=>(await import('/js/firebase.js')).session().user.uid);
 assert.deepEqual(await page.evaluate(async uid=>(await(await import('/js/store.js')).loadSettings(uid)).quickModels,uid),slots);
 const changed=['gpt-6-sol','gpt-6-luna','glm-5.4','grok-4.6'];await privileged(async db=>{const data=(await getDoc(doc(db,'systemConfig/models_routing'))).data();await setDoc(doc(db,'systemConfig/models_routing'),{...data,quickModels:changed,updatedAt:Date.now()});});
 await page.waitForTimeout(300);assert.deepEqual(await page.locator('#paneQuick [data-model-id]').evaluateAll(ns=>ns.map(n=>n.dataset.modelId)),slots);
 await page.locator('[data-customize-quick]').click();await page.getByRole('button',{name:'Сбросить по умолчанию',exact:true}).click();await expect.poll(()=>page.locator('#paneQuick [data-model-id]').evaluateAll(ns=>ns.map(n=>n.dataset.modelId))).toEqual(changed);
 await page.locator('[data-other-models]').click();await page.locator('[data-model-family=other]').click();await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(12);await page.locator('[name=modelSearch]').fill('qwen-3.7');await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(1);
 await page.locator('#modelBack').click();await page.locator('[data-effort-card]').click();await expect(page.locator('[data-effort]')).toHaveCount(7);await page.locator('[data-effort=max]').click();await expect(page.locator('#effortLabel')).toHaveText('Максимум');
 await page.locator('[data-effort-card]').click();await page.locator('[data-effort=minimal]').click();await expect(page.locator('#effortLabel')).toHaveText('Малое');
 await page.locator('[data-customize-quick]').click();
 for(const width of [320,360,390,768]){await page.setViewportSize({width,height:844});const issues=await page.evaluate(()=>{const form=document.querySelector('[data-quick-editor]'),b=form.getBoundingClientRect();return [...form.querySelectorAll('select,button')].filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&(r.width>b.width||r.left<b.left-1||r.right>b.right+1||r.height<42);}).map(n=>n.outerHTML);});assert.deepEqual(issues,[]);}
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:'/home/user/klee-quick-part2-mobile.png',fullPage:true});
 await page.evaluate(async()=>{const {toast,showToast}=await import('/js/ui.js');document.querySelector('#toasts').replaceChildren();toast('Duplicate proof');showToast('Duplicate proof');toast('Different proof');});await expect(page.locator('#toasts .toast')).toHaveCount(1);await page.waitForTimeout(2050);await page.evaluate(async()=>(await import('/js/ui.js')).toast('Duplicate proof'));await expect(page.locator('#toasts .toast')).toHaveCount(1);
 await page.reload();await page.waitForFunction(async()=>!!(await import('/js/firebase.js')).session().user&&!document.querySelector('#chatScreen').inert);await page.locator('#btnModel').click();await expect.poll(()=>page.locator('#paneQuick [data-model-id]').evaluateAll(ns=>ns.map(n=>n.dataset.modelId))).toEqual(changed);await expect(page.locator('#effortLabel')).toHaveText('Малое');
 assert.deepEqual(errors,[]);console.log('PASS Part2: admin quickModels publication; all/other search; disabled slots excluded; personal 4 slots persistence; admin changes cannot overwrite personal slots; reset inherits admin; seven efforts and reload labels; 320/360/390/768 forms; toast aliases replace the active toast. Real Auth/Firestore emulators, mocked providers. Main/API effort mapping remains Part3.');
}catch(error){console.log('QUICK PART2 DEBUG',await page?.locator('#toasts').innerText());throw error;}finally{await browser?.close();await env?.cleanup();await server.close();delete process.env.VITE_USE_EMULATORS;}
