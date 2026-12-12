import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import fs from 'node:fs';
import assert from 'node:assert/strict';
process.env.VITE_USE_EMULATORS='true';
const server=await createServer({configFile:false,root:new URL('../www',import.meta.url).pathname,logLevel:'error',server:{host:'0.0.0.0',port:5202,strictPort:true},plugins:[{name:'direct-github-emulators',transformIndexHtml(html){return html.replace("connect-src 'self' https:","connect-src 'self' https: http://127.0.0.1:9099 http://127.0.0.1:8082 ws://127.0.0.1:5202");}}]});
let browser,env,page;
const SHA='a'.repeat(40),NEXT='b'.repeat(40),source='print("original")\n';
try{
 env=await initializeTestEnvironment({projectId:'fed-ai-local-rules-test',firestore:{host:'127.0.0.1',port:8082,rules:fs.readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
 await server.listen();browser=await chromium.launch({headless:true});page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});const errors=[],calls=[];page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
 await page.route('https://api.github.com/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;assert.equal(req.headers().authorization,'Bearer synthetic-ui-pat');calls.push({method:req.method(),path,body:req.postDataJSON()});
  let data;
  if(path==='/user')data={login:'ui-tester',id:42};
  else if(path==='/repos/owner/hidden'){await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({message:'Not Found'})});return;}
  else if(path==='/repos/owner/repo')data={name:'repo',full_name:'owner/repo',default_branch:'main',size:0};
  else if(path.endsWith('/branches/main')){await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({message:'Branch not found'})});return;}
  else if(path.endsWith('/branches'))data=[];
  else throw Error('Unexpected GitHub path '+path);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.goto('http://127.0.0.1:5202');await expect(page.locator('#auth')).toBeVisible();await page.locator('#tabRegister').click();await page.locator('#aName').fill('Direct PAT tester');await page.locator('#aEmail').fill('pat-'+crypto.randomUUID()+'@example.test');await page.locator('#aPassword').fill('Test-'+crypto.randomUUID());await page.locator('#authSubmit').click();await expect(page.locator('#input')).toBeVisible();await expect(page.locator('#authSubmit')).toBeEnabled();
 await expect(page.locator('#tokenStrip')).toContainText('ТОКЕНЫ ЧАТА',{timeout:20000});
 const uid=await page.evaluate(async()=>(await import('/js/firebase.js')).session().user.uid);
 await page.evaluate(async()=>{const api=await import('/js/firebase.js');await api.activateAdminByCode('WA');});
 await expect(page.locator('#modeSwitch [data-mode=studio]')).toBeVisible({timeout:20000});
 await page.locator('#btnMenu').click();await page.locator('#sideSettings').click();
 const card=page.locator('[data-testid=github-settings]');await expect(card.locator('[name=githubPat]')).toBeVisible();await expect(card).not.toContainText('Для GitHub разблокируйте');
 await card.locator('[name=githubPat]').fill(' synthetic-ui- pat\u200B ');await card.getByRole('button',{name:'Показать PAT',exact:true}).click();await expect(card.locator('[name=githubPat]')).toHaveAttribute('type','text');
 await card.locator('[name=githubRepository]').fill(' https://github.com/owner/repo.git ');await card.locator('[name=githubBranch]').fill(' main ');await expect(card.locator('[name=githubPat]')).toHaveValue(' synthetic-ui- pat\u200B ');await card.getByRole('button',{name:'Проверить и подключить',exact:true}).click();
 await expect(page.locator('#studio')).toHaveClass(/open/);await expect(page.locator('#studioRepoText')).toContainText('owner/repo');await expect(page.locator('#toasts')).toContainText('пустой репозиторий');assert.ok(calls.every(c=>c.method==='GET'));
 await page.locator('#studioBack').click();await page.locator('#btnMenu').click();await page.locator('#sideSettings').click();
 await card.locator('[name=githubRepository]').fill('owner/hidden');await card.getByRole('button',{name:'Проверить и подключить',exact:true}).click();await expect(card.locator('[role=status]')).toContainText('404');await expect(card.locator('[role=status]')).toContainText('PAT');await expect(card.locator('[role=status]')).toContainText('SSO');
 const saved=await page.evaluate(async()=>{const s=await import('/js/store.js'),f=await import('/js/firebase.js');return s.readGitHubConnection(f.session().user.uid);});assert.equal(saved.repository,'owner/repo');assert.equal(saved.token,'synthetic-ui-pat');assert.deepEqual(errors,[]);console.log('PASS GitHub settings: empty repo main404 + empty branch list connects and auto-pulls0files; inaccessible repo404 shows PAT/SSO explanation and preserves previous connection; no remote mutations.');
}catch(error){console.log('GitHub UI:',await page?.locator('[data-testid=github-settings]').innerText().catch(()=>''));throw error;}finally{await browser?.close();await env?.cleanup();await server.close();delete process.env.VITE_USE_EMULATORS;}
