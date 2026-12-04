// Optional UI smoke: install @playwright/test and Chromium, run Vite on :5174.
// No real credentials or cloud requests are used.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});const errors=[];
 page.on('pageerror',e=>errors.push(e.message));await page.route('https://**/*',r=>r.abort());
 await page.goto(process.env.UI_TEST_URL||'http://localhost:5174');await page.waitForSelector('#modelPill',{state:'attached'});
 // Visual fixture only; this does not bypass authentication in application code.
 await page.evaluate(()=>{document.querySelector('#login').hidden=true;document.querySelector('#appBody').hidden=false;});
 const sendBounds=await page.locator('#send').boundingBox();assert.ok(sendBounds.x>=0&&sendBounds.x+sendBounds.width<=390,'Send button fits viewport');await page.locator('#modelPill').click();await page.waitForSelector('dialog.mobile-sheet[open]');assert.ok(await page.locator('.choice-row').count()>0);
 await page.locator('.sheet-heading button').click();await page.waitForSelector('dialog.mobile-sheet',{state:'detached'});
 await page.locator('#menu').click();await page.waitForTimeout(400);assert.ok(await page.locator('#sidebar').isVisible());
 await page.locator('#drawerScrim').click({position:{x:380,y:100}});await page.waitForTimeout(400);assert.equal(await page.locator('#sidebar').isVisible(),false);
 await page.locator('#settingsBtn').click();await page.waitForSelector('#settings[open]');await page.locator('#poolAdd').click();await page.waitForSelector('.key-editor[open]');assert.deepEqual(errors,[]);
 console.log('Mobile UI smoke passed: model sheet, animated close, drawer, settings, key editor; no page errors.');
}finally{await browser.close();}
