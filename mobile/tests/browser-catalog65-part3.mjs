import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const html=fs.readFileSync(new URL('../www/index.html',import.meta.url),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
const server=await createServer({configFile:false,root:new URL('../www',import.meta.url).pathname,appType:'custom',logLevel:'error',server:{host:'0.0.0.0',port:5194,strictPort:true},plugins:[{name:'catalogue-ui-test',configureServer(instance){instance.middlewares.use('/__catalogue',(_,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});}}]});
let browser;
try{
 await server.listen();browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:360,height:800}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://127.0.0.1:5194/__catalogue');
 await page.evaluate(async()=>{
  const ui=await import('/js/ui.js'),config=await import('/js/config.js');window.ui=ui;window.config=config;window.controls=ui.createUI();window.routing=config.createDefaultModelsRouting();window.plan='basic';window.choice='claude-opus-4.8';window.effort='medium';
  window.mountPicker=()=>ui.renderModelPicker({selected:choice,getPlan:()=>plan,getRouting:()=>routing,getEffort:()=>effort,onSelect:id=>{choice=id;},onEffortChange:value=>{effort=value;},getQuota:async()=>null});
  mountPicker();controls.openLayer('layerModel');controls.setModelPane(2);
 });
 await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(61);
 await page.locator('[data-model-family=gemini]').click();await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(14);
 await page.locator('[name=modelSearch]').fill('HYDROGEN');await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(1);await expect(page.locator('#paneOther [data-model-id]')).toHaveAttribute('aria-disabled','true');
 await page.locator('[data-model-family=gpt]').click();await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(0);await expect(page.locator('#paneOther')).toContainText('Модели не найдены');await expect(page.locator('[name=modelSearch]')).toHaveValue('HYDROGEN');
 await page.locator('[name=modelSearch]').fill('');await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(27);
 await page.evaluate(()=>{for(const id of config.PLANS.basic.mainModels)routing.models[id].enabled=false;routing={...routing};});
 await expect(page.locator('#paneQuick [data-model-id]')).toHaveCount(4);
 for(const id of ['claude-opus-4.8','gpt-6-sol','gpt-6-sol','gpt-6-luna'])await expect(page.locator('#layerModel [data-model-id="'+id+'"]').first()).toHaveCount(0);
 await page.evaluate(()=>{for(const row of Object.values(routing.models))row.enabled=false;routing={...routing};});
 await expect(page.locator('#paneQuick [data-model-id]')).toHaveCount(0);await expect(page.locator('#modelLabel')).toHaveText('Нет доступных моделей');
 await page.evaluate(()=>{routing=config.sanitizeModelsRouting({customModels:[{id:'vendor/custom',name:'Custom GPT',family:'gpt'}]});plan='pro';mountPicker();controls.setModelPane(2);});
 await page.locator('[name=modelSearch]').fill('vendor/custom');await expect(page.locator('#paneOther [data-model-id]')).toHaveCount(1);await page.locator('[data-model-id="vendor/custom"]').click();assert.equal(await page.evaluate(()=>choice),'vendor/custom');
 const dropdown=await page.evaluate(async()=>{const {modelSelect,routingKeySelect}=await import('/js/key-pool-ui.js');const r=config.createDefaultModelsRouting();for(const row of Object.values(r.models))row.enabled=false;const disabled=modelSelect('gpt-6-sol','pro',r);const keys=routingKeySelect('missing',[{id:'one',label:'Main',maskedKey:'••••5678',key:'never-show-this-secret',enabled:false}]);return{disabled:disabled.disabled,value:disabled.value,keyText:keys.textContent,keyValue:keys.value};});
 assert.equal(dropdown.disabled,true);assert.equal(dropdown.value,'');assert.ok(dropdown.keyText.includes('••••5678'));assert.ok(!dropdown.keyText.includes('never-show-this-secret'));assert.equal(dropdown.keyValue,'missing');
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
 const logo=await page.locator('.app-brand-logo').evaluate(img=>({loaded:img.complete&&img.naturalWidth>0,src:img.getAttribute('src')}));assert.equal(logo.loaded,true);assert.ok(logo.src.includes('branding/app-logo-512.png'));
 assert.deepEqual(errors,[]);console.log('PASS Part3 UI: family tabs, case-insensitive ID/name search, empty results, locks, disabled recommendations/replacements/all-off, custom models, safe key selector, 360px overflow and original-image logo.');
}finally{await browser?.close();await server.close();}
