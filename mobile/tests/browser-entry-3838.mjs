import{preview}from'vite';import{chromium,expect}from'@playwright/test';import assert from'node:assert/strict';
const server=await preview({configFile:'vite.config.js',preview:{host:'0.0.0.0',port:5385,strictPort:true}});let browser;
try{
 browser=await chromium.launch({args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('https://**/*',r=>r.abort());
 await page.goto('http://127.0.0.1:5385');await page.waitForFunction(()=>__kleeStartup.phase==='ready');await expect(page.locator('#auth')).toBeVisible();await page.locator('#tabRegister').click();await expect(page.locator('#authSubmit')).toHaveText('Зарегистрироваться');assert.deepEqual(errors,[]);
 await page.addInitScript(()=>{if(window.top!==window)return;localStorage.setItem('fed-ai-session-snapshot-v1',JSON.stringify({uid:'synthetic-stale-uid',email:'stale@example.test',name:'Stale Cache',plan:'basic',role:'user',disabled:false,updatedAt:Date.now()}));});
 await page.reload();await page.waitForFunction(()=>__kleeStartup.phase==='ready');await expect(page.locator('#auth')).toBeVisible();assert.equal(await page.locator('#chatScreen').evaluate(n=>n.inert),false);assert.deepEqual(errors,[]);
 const broken=await browser.newPage();await broken.route('**/assets/main-*.js',r=>r.fulfill({contentType:'application/javascript',body:'throw new Error("Synthetic broken main module 3838");'}));await broken.goto('http://127.0.0.1:5385');await expect(broken.locator('#startupError')).toContainText('Synthetic broken main module 3838');assert.equal(await broken.locator('html').getAttribute('data-startup'),'failed');await expect(broken.locator('#auth')).toBeVisible();await broken.locator('#startupError button').click();await expect(broken.locator('#startupError')).toHaveCount(0);
 console.log('PASS 3838 shipping production entry: fresh auth buttons, stale cosmetic cache recovery without inert, failed main module produces dismissible diagnostic instead of silent dead HTML');
}finally{await browser?.close();await new Promise(r=>server.httpServer.close(r));}
