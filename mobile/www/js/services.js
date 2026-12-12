import {getPlan,PACKAGE_IDS} from './config.js';
import { performWebSearch, searchDiagnosticText } from './search.js';
import { safeGetDocs } from './firestore-read.js';
import { loadSettings, updateSettings } from './store.js';
import { $, element, button, guard, toast } from './ui.js';
import { getRecord, putRecord } from './db.js';
import { normalizeBaseUrl } from './llm.js';

export function mountServices({ ui, uid, vault, pool, files, preferences, authorize }) {
  let search = false, disposed = false;
  const urls = new Set(), controllers = new Set();
  function switches() { for(const id of ['rowWeb','rowWebConnector'])$('#'+id)?.setAttribute('aria-checked',String(search)); for (const id of ['swWeb', 'swWebConnector']) $('#' + id).classList.toggle('on', search); }
  for (const id of ['rowWeb', 'rowWebConnector']) $('#' + id).onclick = () => { search = !search; switches(); if (search) toast('Поиск отправляет текст запроса настроенному внешнему сервису'); };
  switches();
  $('#rowWebConnector .sub').textContent = 'Бесплатно: Bing + DuckDuckGo; Tavily опционально';
  $('#layerConnectors .hint').textContent = 'Режим исследования не притворяется веб-поиском. Авто-поиск включён по умолчанию. «Поиск в сети» в меню + принудительно ищет для следующего сообщения; DuckDuckGo не требует ключа.';
  const configButton = button('Поиск в интернете', guard(() => configure()), 'row'); configButton.dataset.servicesSettings='';configButton.hidden=true;$('#layerSettings .sheet-body').append(configButton);
  async function access() { if (disposed) throw new Error('Профиль изменился'); await authorize(uid); }
  async function configure() {
    await access(); const local = await loadSettings(uid);
    const config = local.services || {};
    const panel = ui.createLayer('layerServices', 'Поиск в интернете'); const form = element('form');
    const inputs = {};
    const autoRow=element('label','authfield','Авто-поиск'),auto=element('input');auto.type='checkbox';auto.name='autoSearch';auto.checked=config.autoSearch!==false;autoRow.append(auto);form.append(autoRow);
    const rewriteRow=element('label','authfield','Уточнять поисковый запрос моделью'),rewrite=element('input');rewrite.type='checkbox';rewrite.name='searchRewrite';rewrite.checked=config.searchRewrite!==false;rewriteRow.append(rewrite);form.append(rewriteRow);form.append(element('p','tiny','Перед принудительным/клиентским поиском — короткий запрос к выбранной модели (до 96 выходных токенов). Учитывается тема, название и город. Исходное сообщение не меняется. Расход модели учитывается отдельно. При web_search модель уже формирует запрос, второго уточнения нет. CAPTCHA это не обходит.'));
    const providerRow=element('label','authfield','Провайдер поиска'),provider=element('select','local-search');provider.name='searchProvider';
    for(const [value,label] of [['auto','Авто / бесплатный поиск'],['ddg','DuckDuckGo (без ключа)'],['tavily','Tavily API']]){const option=element('option','',label);option.value=value;provider.append(option);}provider.value=config.searchProvider||'auto';providerRow.append(provider);form.append(providerRow);
    for (const [name, label, type] of [['tavilyKey', 'Tavily API Key (tvly-...)', 'password']]) {
      const row = element('label', 'authfield', label), input = element('input'); input.type = type; input.value = config[name] || ''; input.name = name; input.autocomplete = 'off'; row.append(input); form.append(row); inputs[name] = input;
    }
    form.append(element('p','tiny','Авто использует Tavily при наличии ключа, иначе Bing RSS → DuckDuckGo. Бесплатные сервисы могут блокировать запросы; при сбое ответ не генерируется без проверенных источников. Запрос передаётся выбранному сервису. CAPTCHA DDG возможна; Tavily может тарифицировать запросы. Ключ хранится локально в зашифрованных настройках.'));
    const check=button('Проверить бесплатный поиск',guard(async()=>{check.disabled=true;const controller=new AbortController();controllers.add(controller);report.textContent='Проверяю доступ с этого устройства…';try{const result=await performWebSearch('Python documentation',{signal:controller.signal,onDiagnostic:row=>{report.textContent+=(report.textContent?'\n':'')+searchDiagnosticText([row]);}});report.textContent=searchDiagnosticText(result.diagnostics)+'\nНайдены источники: '+result.results.length;}catch(error){report.textContent=error.name==='AbortError'?'Проверка остановлена':error.message;}finally{controllers.delete(controller);check.disabled=false;}}),'btn'),report=element('pre','tiny');report.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';form.append(check,report);
    const save = element('button', 'btn primary', 'Сохранить сервисы'); save.type = 'submit'; form.append(save);
    form.onsubmit = event => { event.preventDefault(); void (async () => { await access();const tavilyKey=inputs.tavilyKey.value.trim();if(tavilyKey&&!/^tvly-\S+$/.test(tavilyKey))throw new Error('Tavily ключ должен начинаться с tvly-');if(provider.value==='tavily'&&!tavilyKey)throw new Error('Введите Tavily API Key');await updateSettings(uid, { services: {...config,tavilyKey,searchProvider:provider.value,autoSearch:auto.checked,searchRewrite:rewrite.checked} }); panel.remove(); })().catch(error => toast(error.message)); };
    panel.layer.addEventListener('fed-close', () => { inputs.tavilyKey.value = ''; setTimeout(() => panel.remove(), 330); }, { once: true }); panel.body.append(form); ui.openLayer('layerServices');
  }
  async function searchContext(query, { submitted = false } = {}) {
    if(!submitted||!search)return '';await access();const controller=new AbortController();controllers.add(controller);try{return(await performWebSearch(query,{...(await loadSettings(uid)).services,signal:controller.signal})).context;}finally{controllers.delete(controller);}
  }
  async function plans() {
    await access(); const { getDocs, collection, query, limit } = await import('firebase/firestore'); const { initializeFirebase } = await import('./firebase.js');
    await access();
    const body = $('#plansBody'); body.replaceChildren();
    const code = element('input', 'local-search'); code.placeholder = 'Промокод'; code.maxLength = 64;
    body.append(code, button('Применить промокод', guard(async () => {
      await access(); const promoCode = code.value.trim().toUpperCase(); if (!/^[A-Z0-9_-]{3,64}$/.test(promoCode)) throw new Error('Некорректный промокод');
      const { doc, runTransaction } = await import('firebase/firestore'); const db = initializeFirebase().db;
      await runTransaction(db, async transaction => {
        const couponRef = doc(db, 'promoCodes', promoCode), profileRef = doc(db, 'users', uid), redemptionRef = doc(db, 'users', uid, 'redemptions', promoCode);
        const [couponSnapshot, profileSnapshot, redeemed] = await Promise.all([transaction.get(couponRef), transaction.get(profileRef), transaction.get(redemptionRef)]);
        if (!couponSnapshot.exists() || redeemed.exists()) throw new Error('Промокод не найден или уже использован');
        const coupon = couponSnapshot.data(), profile = profileSnapshot.data();
        if (!coupon.enabled || (coupon.expiresAtMs && coupon.expiresAtMs < Date.now()) || (coupon.uses || 0) >= coupon.maxUses) throw new Error('Промокод недействителен');
        const update = { lastPromoCode: promoCode, updatedAt: new Date().toISOString() };
        if (coupon.type === 'credit') update.balance = (profile.balance || 0) + coupon.credit;
        else if (coupon.type === 'plan') update.plan = coupon.plan;
        else if (coupon.type === 'tokens') {if(!Number.isSafeInteger(coupon.tokens)||coupon.tokens<1)throw new Error('Некорректный токенный бонус');update.tokenCredit=(profile.tokenCredit||0)+coupon.tokens;}
        else if (coupon.type === 'discount') update.discountPercent = coupon.percent;
        else throw new Error('Неизвестный тип промокода');
        transaction.update(couponRef, { uses: (coupon.uses || 0) + 1 }); transaction.set(redemptionRef, { code: promoCode, uid, createdAt: new Date().toISOString() }); transaction.update(profileRef, update);
      }); toast('Промокод применён');
    }), 'btn'));

    renderPackageCards(body);
    body.append(element('p','hint','Покупка и активация подписки доступны только в Telegram: @Washybro'));
    ui.openLayer('layerPlans');
  }
  $('#sidePlans').onclick = $('#promoLink').onclick = $('#sidePlan').onclick = guard(plans);$('#sidePlan').setAttribute('role','button');$('#sidePlan').tabIndex=0;$('#sidePlan').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();void plans();}};

  return { abort() { for (const controller of controllers) controller.abort(); }, get search() { return search; }, searchContext, clearSearch(){search=false;switches();},
    dispose() { disposed = true; for (const controller of controllers) controller.abort(); for (const url of urls) URL.revokeObjectURL(url); configButton.remove(); } };
}

export { GitHubClient, GitHubAPIError, GITHUB_API_ORIGIN } from './github.js';

export function renderPackageCards(body){
    for(const id of PACKAGE_IDS){const policy=getPlan(id),card=element('section','card privilege-card');card.dataset.plan=id;card.append(element('h2','',policy.name),element('p','',policy.priceRub.toLocaleString('ru-RU')+' ₽/мес'),element('p','',id==='max'?'Безлимит ∞':policy.windowTokens.toLocaleString('ru-RU')+' ток. / '+policy.windowMs/3600000+' ч · '+policy.weekTokens.toLocaleString('ru-RU')+' ток. / неделю'),element('p','',({none:'Лёгкие модели · Sonnet и Hydrogen: 2× расход',lite:'Все лёгкие модели · 1×',basic:'Лёгкие 1×; Opus 5, китайские модели и Grok 4.7: 2×',plus:'Лёгкие и средние модели · 1×',pro:'Лёгкие и средние 1×; Astra, Fable 5.2, Carbon: 2×',ultra:'Все модели · 1×',max:'Все модели · 1×'})[id]));if(id!=='none')card.append(button('Активировать через @Washybro',()=>window.open('https://t.me/Washybro','_blank','noopener,noreferrer'),'btn'));body.append(card);}
}
