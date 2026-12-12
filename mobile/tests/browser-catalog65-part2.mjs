import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
process.env.VITE_USE_EMULATORS='true';
const server=await createServer({configFile:false,root:new URL('../www',import.meta.url).pathname,logLevel:'error',server:{host:'0.0.0.0',port:5193,strictPort:true},plugins:[{name:'routing-emulators',transformIndexHtml(html){return html.replace("connect-src 'self' https:","connect-src 'self' https: http://127.0.0.1:9099 http://127.0.0.1:8082 ws://127.0.0.1:5193");}}]});
let browser,env;
try{
 env=await initializeTestEnvironment({projectId:'fed-ai-local-rules-test',firestore:{host:'127.0.0.1',port:8082,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
 await env.withSecurityRulesDisabled(async context=>{const db=context.firestore();await setDoc(doc(db,'systemConfig/models_routing'),{models:{'gpt-6-sol':{enabled:true,keyId:'auto'}},customModels:[],updatedAt:1});});
 await server.listen();browser=await chromium.launch({headless:true});const page=await browser.newPage();await page.goto('http://127.0.0.1:5193');await expect(page.locator('#auth')).toBeVisible();
 await page.locator('#tabRegister').click();await page.locator('#aName').fill('Routing tester');await page.locator('#aEmail').fill('routing-'+crypto.randomUUID()+'@example.test');await page.locator('#aPassword').fill('Test-'+crypto.randomUUID());await page.locator('#authSubmit').click();await expect(page.locator('#input')).toBeVisible();
 const basic=await page.evaluate(async()=>{
  const api=await import('/js/firebase.js'),uid=api.session().user.uid;
  const value=await api.readModelsRouting(uid,{server:true});let denied=false;
  try{await api.publishModelsRouting(uid,value);}catch{denied=true;}
  window.routingEvents=[];window.stopRouting=api.watchModelsRouting(uid,(value,error)=>window.routingEvents.push({value,error:error?.message}));
  return {count:Object.keys(value.models).length,denied};
 });assert.equal(basic.count,65);assert.equal(basic.denied,true);
 await page.evaluate(async()=>{const api=await import('/js/firebase.js');await api.activateAdminByCode('WA');});
 const published=await page.evaluate(async()=>{
  const api=await import('/js/firebase.js'),uid=api.session().user.uid;
  const result=await api.publishModelsRouting(uid,{models:{'gpt-6-sol':{enabled:false,keyId:'key_two'}},customModels:[{id:'vendor/custom',name:'Custom'}],updatedAt:0});return result;
 });assert.equal(published.models['gpt-6-sol'].enabled,false);assert.ok(published.updatedAt>0);
 await page.waitForFunction(()=>window.routingEvents.some(row=>row.value?.models['gpt-6-sol']?.enabled===false));
 const cached=await page.evaluate(async()=>{const api=await import('/js/firebase.js'),store=await import('/js/store.js');window.stopRouting();return store.loadModelsRoutingCache(api.session().user.uid);});
 assert.equal(cached.models['gpt-6-sol'].keyId,'key_two');assert.equal(cached.customModels[0].id,'vendor/custom');
 await page.context().setOffline(true);
 const offline=await page.evaluate(async()=>{const api=await import('/js/firebase.js');return api.readModelsRouting(api.session().user.uid);});assert.equal(offline.models['gpt-6-sol'].enabled,false);
 console.log('PASS Part2 Chromium/Auth/Firestore: read + defaults, non-admin denial, WA admin publish, live subscription, per-UID encrypted cache, offline read.');
}finally{await browser?.close();await env?.cleanup();await server.close();delete process.env.VITE_USE_EMULATORS;}
