import {chromium,expect} from '@playwright/test';
import {createServer,build,preview} from 'vite';
import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import assert from 'node:assert/strict';
process.env.VITE_USE_EMULATORS='true';
const production=process.env.STARTUP_PRODUCTION==='1';
const out='/home/user/releases/prompt3838/emulator-web';
const testBridge={name:'startup-test-only-bridge',transform(code,id){if(id.endsWith('/startup-errors.js'))return code.replaceAll('try {const result=',"try {if(globalThis.__KLEE_TEST_FAIL_STEP__===name)throw new Error('Injected startup failure: '+name);const result=");},resolveId(id){if(id==='/__startup_bridge.js')return '\0startup-bridge';},load(id){if(id==='\0startup-bridge')return "import * as auth from '/js/auth.js';import * as firebase from '/js/firebase.js';import * as store from '/js/store.js';window.__startupTest={auth,firebase,store};";},transformIndexHtml:{order:'pre',handler(html){return html.replace("connect-src 'self' https:","connect-src 'self' https: http://127.0.0.1:9099 http://127.0.0.1:8082").replace('</body>','<script type="module" src="/__startup_bridge.js"></script></body>');}}};
let server,browser,env;
try{
 if(production){await build({configFile:false,root:'www',logLevel:'error',define:{'import.meta.env.DEV':'true'},plugins:[testBridge],build:{outDir:out,emptyOutDir:true,target:'es2020'}});server=await preview({configFile:false,root:'www',build:{outDir:out},preview:{host:'0.0.0.0',port:5384,strictPort:true}});}
 else{server=await createServer({configFile:false,root:'www',logLevel:'error',plugins:[testBridge],server:{host:'0.0.0.0',port:5384,strictPort:true}});await server.listen();}
 env=await initializeTestEnvironment({projectId:'fed-ai-local-rules-test',firestore:{host:'127.0.0.1',port:8082}});
 browser=await chromium.launch({args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&!/net::|Failed to load resource|Firestore.*transport/.test(m.text()))console.log('BROWSER:',m.text());});
 await page.route('https://fonts.googleapis.com/**',r=>r.abort());await page.route('https://fonts.gstatic.com/**',r=>r.abort());
 let sent=0;await page.route('https://startup3838.test/**',r=>{sent++;return r.fulfill({status:200,contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"Ответ проверки 3838"}}],"usage":{"prompt_tokens":10,"completion_tokens":10,"total_tokens":20}}\n\ndata: [DONE]\n\n'});});
 await page.goto('http://127.0.0.1:5384');await page.waitForFunction(()=>window.__startupTest&&window.__kleeStartup?.phase==='ready');
 await page.locator('#tabRegister').click();await page.locator('#aName').fill('Startup Check');await page.locator('#aEmail').fill(`startup-${Date.now()}@example.test`);await page.locator('#aPassword').fill('Synthetic-Password-3838');await page.locator('#authSubmit').click();
 const ready=async()=>{await page.waitForFunction(()=>document.documentElement.dataset.startup==='account-ready'&&!document.querySelector('#chatScreen').inert);await expect(page.locator('#chatScreen')).toBeVisible();assert.equal(await page.locator('#greeting').count(),1);assert.equal(await page.locator('#chatInner').count(),1);};
 await ready();const firstUid=await page.evaluate(()=>__startupTest.firebase.session().user.uid);
 async function configure(){await page.evaluate(async()=>{const {firebase,store}=__startupTest;await store.saveSharedGatewayCache(firebase.session().user.uid,{baseUrl:'https://startup3838.test/v1',keys:[{id:'synthetic3838',key:'synthetic-startup-3838',enabled:true}],revision:1,updatedAt:Date.now()});});}
 async function clickChecks(send=true){
  await page.locator('#btnMenu').click();await expect(page.locator('#sidebar')).toHaveClass(/open/);
  await page.locator('#btnNewChat').click();await expect(page.locator('#sidebar')).not.toHaveClass(/open/);await expect(page.locator('#welcome')).toBeVisible();
  await page.locator('#btnPlus').click();await expect(page.locator('#layerAttach')).toHaveClass(/open/);await page.locator('#btnPlus').click();await page.waitForTimeout(400);
  await page.locator('#btnModel').click();await expect(page.locator('#modelWheel')).toHaveClass(/is-open/);await page.locator('#modelWheelClose').click();await page.waitForTimeout(700);
  if(send){await configure();await page.locator('#input').fill('Проверка запуска');await page.locator('#btnSend').click();await expect(page.locator('.msg.assistant').last()).toContainText('Ответ проверки 3838');assert.ok(sent>0);}
  const blocked=await page.evaluate(()=>[...document.querySelectorAll('.layer:not(.open),#sidebar:not(.open),#admin:not(.open),#scrim:not(.on),#depthPopover:not(.is-open),#voicePanel:not(.is-open)')].filter(n=>getComputedStyle(n).display!=='none'&&(getComputedStyle(n).pointerEvents!=='none'||getComputedStyle(n).visibility!=='hidden')).map(n=>n.id));assert.deepEqual(blocked,[]);
  const radius=await page.locator('#composer').evaluate(n=>getComputedStyle(n).borderBottomLeftRadius);assert.equal(radius,'28px');
 }
 await clickChecks();assert.deepEqual(await page.evaluate(()=>__kleeStartup.errors),[]);
 await page.reload();await ready();await expect(page.locator('.msg.assistant').last()).toContainText('Ответ проверки 3838');await clickChecks();
 // Real UID transition reproduces the previously destructive #messages.replaceChildren path.
 await page.evaluate(async()=>{await __startupTest.firebase.register('second-'+Date.now()+'@example.test','Synthetic-Password-3838','Second Account');});await ready();
 await expect.poll(()=>page.evaluate(()=>__startupTest.firebase.session().user.uid)).not.toBe(firstUid);await clickChecks();
 await expect.poll(()=>page.evaluate(async()=> (await __startupTest.auth.savedAccounts()).length)).toBe(2);
 await page.evaluate(uid=>__startupTest.auth.switchSavedAccount(uid),firstUid);await ready();await clickChecks();
 for(const theme of ['light','dark']){await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.screenshot({path:`/home/user/releases/prompt3838/startup-${production?'production':'dev'}-${theme}.png`});}
 assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>__kleeStartup.errors),[]);
 // Fault injection verifies optional mount failures do not prevent chat and real send.
 for(const step of ['liquid-glass','settings-ui','model-wheel','studio','chat-experience','quick-actions','services','projects']){
  await page.addInitScript(value=>{window.__KLEE_TEST_FAIL_STEP__=value;},step);await page.reload();await ready();
  assert.ok(await page.locator('#startupError').isVisible(),step+' reports error');await page.locator('#startupError button').click();
  await page.locator('#btnMenu').click();await expect(page.locator('#sidebar')).toHaveClass(/open/);await page.locator('#btnNewChat').click();
  await configure();await page.locator('#input').fill('Проверка изоляции '+step);await page.locator('#btnSend').click();await expect(page.locator('.msg.assistant').last()).toContainText('Ответ проверки 3838');
  assert.equal(await page.evaluate(()=>__kleeStartup.steps[window.__KLEE_TEST_FAIL_STEP__]),'failed');
 }
 assert.deepEqual(errors,[]);
 // Global error/rejection diagnostics remain compact, dismissible, and do not become a screen scrim.
 await page.evaluate(()=>{window.dispatchEvent(new ErrorEvent('error',{message:'Synthetic startup diagnostic',filename:'diagnostic.js',error:new Error('Synthetic startup diagnostic')}));});await expect(page.locator('#startupError')).toContainText('diagnostic.js');await page.locator('#startupError button').click();
 await page.evaluate(()=>window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection',{promise:Promise.resolve(),reason:new Error('Synthetic rejection')})));await expect(page.locator('#startupError')).toContainText('Synthetic rejection');
 console.log(`PASS 3838 ${production?'production bundle':'dev'} real main.js: completed boot, register, cached reload, UID switch/back, real Menu/NewChat/Model/Plus/Send effects, mocked SSE response, closed overlays, composer 28px, 8 isolated feature failures, global diagnostics`);
}finally{await browser?.close();await env?.cleanup();if(production)await new Promise(r=>server.httpServer.close(r));else await server?.close();}
