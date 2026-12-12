import {createServer} from 'vite';
import {chromium} from '@playwright/test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const html=fs.readFileSync('www/index.html','utf8').replace(/<script type="module"[^>]*><\/script>/g,'');
const server=await createServer({configFile:false,root:process.cwd()+'/www',logLevel:'error',server:{host:'0.0.0.0',allowedHosts:true,port:5356},plugins:[{name:'catalog36',configureServer(s){s.middlewares.use('/__36',(q,r)=>{r.setHeader('Content-Type','text/html; charset=utf-8');r.end(html);});}}]});let browser;
try{
 await server.listen();browser=await chromium.launch({args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('https://**/*',r=>r.abort());await page.goto('http://localhost:5356/__36');
 const result=await page.evaluate(async()=>{
  localStorage.setItem('systemModels',JSON.stringify([{id:'gpt-5',name:'STALE'}]));
  const c=await import('/js/config.js'),ui=await import('/js/ui.js');
  const routing=c.sanitizeModelsRouting({customModels:[{id:'vendor/stale',name:'STALE CUSTOM'}],models:{'gpt-5':{enabled:true}}});
  window.picker=ui.renderModelPicker({selected:'sonnet-5.5',plan:'admin',routing,onSelect(){},onLocked(){}});
  const ids=Array.from(document.querySelectorAll('[data-model-results] [data-model-id]'),n=>n.dataset.modelId);
  return {ids,count:document.querySelector('.model-results-count').textContent};
 });assert.equal(result.count,'Найдено: 36');assert.equal(result.ids.length,36);assert.equal(new Set(result.ids).size,36);assert.ok(!result.ids.includes('gpt-5')&&!result.ids.includes('vendor/stale'));
 for(const [family,count] of [['gemini',7],['gpt',7],['claude',7],['other',15],['all',36]]){await page.locator('[data-model-family='+family+']').evaluate(n=>n.click());assert.equal(await page.locator('[data-model-results] [data-model-id]').count(),count);}
 await page.locator('[name=modelSearch]').evaluate(n=>{n.value='Carbon';n.dispatchEvent(new Event('input'));});assert.equal(await page.locator('[data-model-results] [data-model-id]').count(),1);assert.equal(await page.locator('[data-model-results] [data-model-id]').getAttribute('data-model-id'),'gemini-carbon');
 await page.evaluate(async()=>{picker.dispose();const c=await import('/js/config.js'),{mountModelWheel}=await import('/js/model-wheel.js');for(const id of ['chatScreen','composer']){const n=document.getElementById(id);if(n){n.hidden=false;n.inert=false;n.classList.remove("hidden");}}window.wheel=mountModelWheel({getModels:()=>[...c.MODELS,{id:'gpt-5',name:'STALE'},{id:'vendor/stale',name:'STALE CUSTOM'}],getSelected:()=> 'sonnet-5.5',onSelect(){},haptics:()=>false});});
 const button=page.locator('#btnModel');await button.dispatchEvent('pointerdown',{pointerId:1,isPrimary:true,button:0,clientX:180,clientY:750});await page.waitForTimeout(600);await button.dispatchEvent('pointerup',{pointerId:1,isPrimary:true,button:0,clientX:180,clientY:750});
 assert.equal(await page.locator('.model-wheel-row').count(),36);assert.ok(!(await page.locator('#modelWheelList').innerText()).includes('STALE'));await page.screenshot({path:'/home/user/releases/prompt3535-36/catalog-wheel.png'});await page.evaluate(()=>wheel.dispose());assert.deepEqual(errors,[]);console.log('PASS 3535: picker 36, Gemini7/GPT7/Claude7/Other15, Carbon search, wheel36, stale localStorage/custom entries excluded');
}finally{await browser?.close();await server.close();}
