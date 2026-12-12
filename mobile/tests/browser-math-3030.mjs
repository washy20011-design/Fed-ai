import {createServer} from 'vite';
import {chromium} from '@playwright/test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const html=fs.readFileSync('www/index.html','utf8').replace(/<script type="module"[^>]*><\/script>/g,'');
const server=await createServer({configFile:false,root:process.cwd()+'/www',logLevel:'error',server:{host:'0.0.0.0',allowedHosts:true,port:5300},plugins:[{name:'math3030',configureServer(s){s.middlewares.use('/__3030',(q,r)=>{r.setHeader('Content-Type','text/html; charset=utf-8');r.end(html);});}}]});let browser;
try{
 await server.listen();browser=await chromium.launch({args:['--no-sandbox']});const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],requests=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>requests.push(r.url()));await page.route('https://**/*',r=>r.abort());await page.goto('http://localhost:5300/__3030');
 await page.evaluate(async()=>{document.querySelector('#auth').classList.add('hidden');document.querySelector('#chatScreen').classList.remove('hidden');window.UI=await import('/js/ui.js');window.ui=UI.createUI();window.view=new UI.ChatView(ui,{});window.snapshot={chat:{id:'math3030'},messages:[{id:'m',role:'assistant',status:'complete',model:'claude-sonnet-5.5',effort:'low',content:'Обычный текст'}],streaming:false};view.render(snapshot);});
 assert.equal(requests.some(url=>/math-render|katex/.test(url)),false,'plain text must not load KaTeX');
 const source=String.raw`Геометрия:
\[ \angle ABC = \angle ACB \Rightarrow AB = AC \]
Равенство \(DF=DE\). Затем $$\frac{a}{b} = \sqrt{x}$$ и $x_1^2+1$.
[ \angle DEF \perp AB ] и ((DF=DE)).
Цена $50 и $60; код `+'`'+String.raw`\(literal\) $x^2$`+'`'+'.\n```tex\n'+String.raw`\[ \angle CODE \]`+'\n```';
 await page.evaluate(source=>{snapshot.messages[0].content=source;view.render(snapshot);},source);await page.waitForFunction(()=>document.querySelectorAll('#chatInner .katex').length===6);assert.equal(await page.locator('#chatInner pre [data-klee-math],#chatInner code [data-klee-math]').count(),0);assert.match(await page.locator('#chatInner .md').innerText(),/Цена \$50 и \$60/);assert.match(await page.locator('#chatInner pre code').innerText(),/\\angle CODE/);assert.equal(await page.locator('#chatInner .katex-error').count(),0);assert.equal(await page.locator('#chatInner .katex-html').count(),6);assert.ok(requests.some(u=>/katex.*\.(?:woff2|woff|ttf)/i.test(u)),'math fonts load locally');
 const geometries=[];
 for(const width of [320,360,390,430])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height:844});await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;document.querySelector('#messages').scrollTop=0;document.querySelector('#tsCount').textContent='В этом чате: 999 999 / 1 000 000 токенов. Подробная строка, которая переносится на узком экране.';},theme);await page.waitForTimeout(100);
  const geometry=await page.evaluate(()=>{const caption=document.querySelector('#chatInner .ai-meta').getBoundingClientRect(),tokens=document.querySelector('#tokenStrip').getBoundingClientRect();return {width:innerWidth,caption:caption.top,tokens:tokens.bottom,clearance:document.querySelector('#chatPage').style.getPropertyValue('--chat-top-clearance'),overflow:document.documentElement.scrollWidth>innerWidth};});assert.ok(geometry.caption>=geometry.tokens+16,JSON.stringify(geometry));assert.equal(geometry.overflow,false);geometries.push(geometry);
 }
 await page.setViewportSize({width:390,height:844});await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(70);await page.screenshot({path:'/home/user/releases/prompt3030/math-light.png'});await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:'/home/user/releases/prompt3030/math-dark.png'});
 await page.evaluate(()=>{const host=document.createElement('div');host.id='longMath';host.className='md';document.querySelector('#chatInner').append(host);UI.renderMarkdown(host,'$$'+Array.from({length:150},(_,i)=>'x_{'+i+'}').join('+')+'=0$$');});await page.waitForFunction(()=>document.querySelector('#longMath .katex'));const long=await page.locator('#longMath .klee-math-block').evaluate(n=>({scroll:n.scrollWidth,width:n.clientWidth,page:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(long.scroll>long.width);assert.equal(long.page,long.viewport);
 await page.evaluate(()=>{window.mathInjection=0;UI.renderMarkdown(document.querySelector('#longMath'),String.raw`\(\href{javascript:window.mathInjection=1}{click}\)`);});await page.waitForTimeout(100);assert.equal(await page.locator('#longMath a[href^="javascript:"]').count(),0);assert.equal(await page.evaluate(()=>mathInjection),0);
 // A changed answer while an import/render job is pending must not receive stale formulas.
 await page.evaluate(()=>{const n=document.querySelector('#longMath');UI.renderMarkdown(n,'$x^2$');UI.renderMarkdown(n,'Новый ответ без математики');});await page.waitForTimeout(60);assert.equal(await page.locator('#longMath .katex').count(),0);
 await page.evaluate(()=>{view.clear();ui.dispose();});assert.deepEqual(errors,[]);
 // Test a failed lazy import in an isolated context: readable typography is immediate.
 const offline=await browser.newPage();await offline.route('https://**/*',r=>r.abort());await offline.route('**/js/math-render.js*',r=>r.abort());await offline.goto('http://localhost:5300/__3030');const fallback=await offline.evaluate(async()=>{const {renderMarkdown}=await import('/js/ui.js');const n=document.createElement('div');document.body.append(n);renderMarkdown(n,String.raw`\[\angle ABC \Rightarrow AB \perp CD, \frac{a}{b}\]`);return n.innerText;});assert.match(fallback,/∠ ABC ⇒ AB ⊥ CD, a\/b/);assert.ok(!fallback.includes('\\angle'));await offline.close();
 console.log('PASS 3030 math: six exact/legacy formulas, protected code/currency, local KaTeX/fonts, typography fallback, long equation scroll, XSS/stale-render guards, eight header/token-caption layouts',JSON.stringify(geometries));
}finally{await browser?.close();await server.close();}
