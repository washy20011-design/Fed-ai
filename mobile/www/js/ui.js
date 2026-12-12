import {fuzzyFilterList,fuzzyScoreItem,modelSearchItem} from './fuzzy-search.js';
import {mountTokenPopover} from './token-popover.js';
import {startupStep} from './startup-errors.js';
import {scheduleClipboardClear,watchSecretCopies} from './clipboard-security.js';
watchSecretCopies();
import {setComposerStreaming} from './mode-pager.js';
import {splitQuizBlocks} from './rich-content.js';
import {mountChatSearch} from './chat-search.js';
import {mountModelLabel} from './model-label.js';
import {createActionPopover} from './action-popover.js';
import {speakVoice,stopVoice} from './voice.js';
import {saveBlob} from './download.js';
// 1616: disclose extra paid recognition calls and text-only final synthesis.
export {visualBatchConfirmation} from './visual-batching.js';
// The model wheel owns its body-level portal independently of the drawer.
export {mountModelWheel} from './model-wheel.js';
import {mountMotion} from './motion.js';
import {mountLiquidGlass} from './liquid-glass.js';
import {normalizeDepth} from './depth.js';
export { normalizeGitHubFields } from './github-fields.js';
import { loadModelsRoutingCache, loadSettings, saveQuickModels, resetQuickModels, saveEffort, readQuickModelsSnapshot } from './store.js';
import { MODELS,isAdminProfile, getPlan, getModel, normalizeModel, normalizePlan, isOwnerAdminEmail, getEnabledModels, resolveQuickModels, isModelAvailable, modelMultiplier, EFFORT_NAMES, normalizeEffort } from './config.js';
import { session as firebaseSession, watchSession, watchModelsRouting, readModelsRouting } from './firebase.js';
import { TokenQuotaTracker } from './key-engine.js';
import { Capacitor, registerPlugin } from '@capacitor/core';
import DOMPurify from 'dompurify';
import {thinkingIsActive,thinkingElapsed,thinkingSeconds} from './thinking-time.js';
import {parseMarkdown} from './markdown.js';
import {mountChatClearance} from './chat-layout.js';
import {isImageAttachment} from './vision-data.js';
let highlighter,highlightLoading;
function loadHighlighter(){return highlightLoading??=import('highlight.js/lib/common').then(module=>highlighter=module.default).catch(error=>{highlightLoading=null;throw error;});}
import { backDispatcher } from './android.js';

export const $ = selector => document.querySelector(selector);
export function positionAttachmentMenu(){
 const plus=document.getElementById('btnPlus'),layer=document.getElementById('layerAttach');if(!plus||!layer)return;
 const btnRect=plus.getBoundingClientRect();
 layer.querySelector('.sheet')?.classList.add('plus-menu-popover');
 layer.style.setProperty('--attach-left',btnRect.left+'px');
 layer.style.setProperty('--attach-bottom',(window.innerHeight-btnRect.top+8)+'px');
 layer.style.setProperty('--attach-width',Math.min(310,window.innerWidth-btnRect.left-12)+'px');
 layer.style.setProperty('--attach-clearance','0px');
}
export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(text, handler, className = 'btn') {
  const node = element('button', className, text); node.type = 'button';
  node.addEventListener('click', handler); return node;
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); if(/^(?:sk-|gk-|gh[pousr]_|github_pat_)/.test(text))scheduleClipboardClear(text); return; } catch { /* WebView may deny clipboard API without permission. */ }
  const input = element('textarea'); input.value = text; input.style.position = 'fixed'; input.style.opacity = '0';
  document.body.append(input); input.select();
  try { if (!document.execCommand('copy')) throw new Error('Копирование недоступно'); }
  finally { input.remove(); }
}
let toastTimer;
export function showToast(message){
 const box=$('#toasts');if(!box)return false;clearTimeout(toastTimer);
 let node=box.querySelector('.toast');if(!node){node=element('div','toast');node.setAttribute('role','status');}node.textContent=String(message);box.replaceChildren(node);
 toastTimer=setTimeout(()=>{node.remove();toastTimer=null;},3000);return true;
}
export function requestErrorCard(message,onRetry){
 const card=element('section','request-error-card');card.setAttribute('role','alert');card.append(element('p','',String(message||'Не удалось получить ответ')));
 if(onRetry)card.append(button('Повторить запрос',guard(onRetry),'btn request-retry'));return card;
}
export const toast = showToast;
export function guard(operation) { return (...args) => { void Promise.resolve().then(() => operation(...args)).catch(error => toast(error.message)); }; }

// Display policy only. Server Rules and committed profiles remain authoritative.
export function hasAdminAccess(profile, authUser) {
  return isAdminProfile(profile);
}
export function openAdminCodeDialog({ ui, activate, onActivated }) {
  const existing = document.getElementById('layerAdminCode');
  if (existing?.classList.contains('open')) { ui.openLayer(existing.id); existing.querySelector('input')?.focus(); return; }
  existing?.remove();
  const panel = ui.createLayer('layerAdminCode', 'Вход админа (код)'), form = element('form');
  const label = element('label', 'authfield', 'Код администратора'), input = element('input');
  input.name = 'adminCode'; input.type = 'password'; input.maxLength = 32; input.required = true;
  input.autocomplete = 'off'; input.autocapitalize = 'characters'; input.spellcheck = false; label.append(input);
  const submit = element('button', 'btn primary', 'Активировать и открыть админ-панель'); submit.type = 'submit';
  const status = element('p', 'hint'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  form.append(label, element('p', 'hint', 'Вход выполняется для текущего аккаунта. Активация требует интернета и новых правил Firestore.'), submit, status);
  let busy = false, closed = false;
  form.onsubmit = event => {
    event.preventDefault(); if (busy || closed) return;
    busy = true; submit.disabled = true; status.textContent = 'Проверяем код и сохраняем права…';
    const code = input.value; input.value = '';
    void (async () => {
      const profile = await activate(code);
      if (closed) return;
      status.textContent = 'Права администратора активированы';
      await onActivated(profile);
      if (!closed) panel.remove();
    })().catch(error => { if (!closed) status.textContent = error.message; }).finally(() => { busy = false; submit.disabled = false; input.value = ''; });
  };
  panel.layer.addEventListener('fed-close', () => {
    closed = true; input.value = '';
    queueMicrotask(() => { if (document.getElementById('layerAdminCode') === panel.layer) panel.remove(); });
  }, { once: true });
  panel.body.append(form); ui.openLayer('layerAdminCode'); input.focus();
  return panel;
}

let activePicker;
export function shortEffort(value){return {none:'выкл',minimal:'низк',low:'низк',medium:'сред',high:'выс',xhigh:'выс',max:'выс'}[normalizeEffort(value)];}
export function assistantLabel(message){return (getModel(message.model)?.name||message.model||'klee')+(message.depth?' / '+normalizeDepth(message.depth).toUpperCase():'/'+shortEffort(message.effort||'medium'));}
const effortValue = normalizeEffort;
export function formatResetTime(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
// Catalogue UI: routing IDs/metadata only; no provider secrets.
export function renderModelPicker(options) {
  activePicker?.dispose();
  const { onSelect, onSettings, onEffort, onEffortChange, onLocked } = options;
  const quick = $('#paneQuick'), other = $('#paneOther'), effortPane = $('#paneEffort'), layer = $('#layerModel');
  const snapshot = firebaseSession();
  const uid = snapshot.user?.uid;
  let selected = options.selected, currentPlan, timer, disposed = false, polling = false;
  let routing = options.routing, family = 'all', query = '', unwatchRouting, routingVersion = 0;
  let effort = effortValue(options.getEffort?.() ?? options.effort ?? $('#effortLabel')?.textContent);
  const legacyEfforts = new Map();
  const ownedQuota = !options.quota && !options.getQuota && uid ? new TokenQuotaTracker(uid, () => import('./firebase.js')) : null;
  const quota = options.quota || ownedQuota;
  let footnote, effortLabel, quickEditorOpen = false, preferencesReady = !uid, preferenceBusy = false;
  let userSlots = uid ? readQuickModelsSnapshot(uid, routing) : null;
  function quickRecommendations() {
    return resolveQuickModels(userSlots, routing).filter(Boolean).map(id => {
      const model = getModel(id, routing);
      return { ...model, locked: !isModelAvailable(id, currentPlan, routing), multiplier: modelMultiplier(id, currentPlan, routing) };
    });
  }
  function quickEditor() {
    const editor = element('form', 'quick-model-editor'); editor.dataset.quickEditor = '';
    editor.setAttribute('aria-label', 'Настроить быстрые модели');
    editor.append(element('h4', '', '4 слота быстрого доступа'), element('p', 'hint', 'Можно выбрать любую включённую модель. Выбор слота не снимает ограничения тарифа.'));
    const catalog = getEnabledModels(routing), selectedSlots = resolveQuickModels(userSlots, routing), selects = [];
    for (let i = 0; i < 4; i++) {
      const field = element('label', 'form-field', 'Слот ' + (i + 1)), select = element('select');
      select.name = 'quickModel' + (i + 1); select.dataset.quickSlot = String(i);
      for (const model of catalog) {
        const option = element('option', '', model.name + (isModelAvailable(model.id, currentPlan, routing) ? '' : ' · ' + model.minPlan.toUpperCase()));
        option.value = model.id; select.append(option);
      }
      if (selectedSlots[i]) select.value = selectedSlots[i];
      select.disabled = !preferencesReady || preferenceBusy || !uid || !catalog.length;
      field.append(select); editor.append(field); selects.push(select);
    }
    const actions = element('div', 'quick-model-actions');
    const save = element('button', 'btn primary', 'Сохранить быстрые модели'); save.type = 'submit';
    save.disabled = !preferencesReady || preferenceBusy || !uid || !catalog.length;
    const reset = button('Сбросить по умолчанию', guard(async () => {
      if (preferenceBusy || !uid) return;
      preferenceBusy = true; build();
      try { await resetQuickModels(uid); if (!disposed) { userSlots = null; quickEditorOpen = false; toast('Быстрые модели сброшены по умолчанию'); } }
      finally { preferenceBusy = false; if (!disposed) build(); }
    })); reset.disabled = preferenceBusy || !preferencesReady || !uid;
    const cancel = button('Закрыть', () => { quickEditorOpen = false; build(); });
    actions.append(save, reset, cancel); editor.append(actions);
    editor.onsubmit = event => {
      event.preventDefault(); if (preferenceBusy || !uid) return;
      const slots = selects.map(select => select.value); preferenceBusy = true; build();
      void saveQuickModels(uid, slots, routing).then(() => {
        if (!disposed) { userSlots = slots; quickEditorOpen = false; toast('Быстрые модели сохранены'); }
      }).catch(error => { if (!disposed) toast(error.message); }).finally(() => { preferenceBusy = false; if (!disposed) build(); });
    };
    return editor;
  }
  function planId() { return normalizePlan(options.getPlan?.() ?? options.plan ?? firebaseSession().profile?.plan); }
  function navigate(index) { layer.dispatchEvent(new CustomEvent('fed-model-navigate', { detail: index })); }
  function row(model) {
    const entry = button('', guard(async () => {
      if (model.locked) {
        if (onLocked) await onLocked(model); else toast(`Модель доступна на тарифе ${model.requiredPlan === 'lite' ? 'Lite' : 'Pro'}`);
        return;
      }
      if (typeof onSelect !== 'function') throw new Error('Не подключено сохранение выбранной модели');
      await onSelect(model.id);
      if (!disposed) { selected = model.id; build(); }
    }), 'row model-choice');
    entry.dataset.modelId = model.id; entry.setAttribute('aria-pressed', String(model.id === normalizeModel(selected, currentPlan, routing)));
    entry.setAttribute('aria-disabled', String(!!model.locked));
    const content = element('div', 'grow'), title = element('div', 'title model-choice-title', model.name);
    if (model.multiplier === 2) title.append(element('span', 'model-cost-badge', '×2'));
    if (model.locked) title.append(element('span', 'model-plan-badge', model.requiredPlan === 'lite' ? 'Lite' : 'Pro'));
    content.append(title);
    if (model.description) content.append(element('div', 'model-description', model.description));
    content.append(element('div', 'sub model-capabilities', '1M ctx · vision'));
    const modelCheck=element('span','right model-check');
    if(model.locked){modelCheck.dataset.modelLocked='';modelCheck.setAttribute('aria-label','Недоступно');modelCheck.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';}else modelCheck.textContent=model.id===normalizeModel(selected,currentPlan)?'✓':'';
    entry.append(content,modelCheck);
    entry.setAttribute('aria-label', `${model.name}, 1M ctx, vision${model.multiplier === 2 ? ', расход ×2' : ''}${model.locked ? ', требуется ' + model.requiredPlan : ''}`);
    return entry;
  }
  function build() {
    currentPlan = planId(); quick.replaceChildren(); other.replaceChildren();
    const primary = element('div', 'model-primary-card'); primary.dataset.modelCard = 'primary';
    const recommendations = quickRecommendations();
    for (const model of recommendations) primary.append(row(model));
    if (!recommendations.length) primary.append(element('p', 'model-empty', 'Нет включённых моделей для вашего тарифа. Обратитесь к администратору.'));
    footnote = element('p', 'model-quota-note', 'Загружаем учёт токенов…'); footnote.dataset.quotaNote = '';
    footnote.setAttribute('role', 'status'); footnote.setAttribute('aria-live', 'off');
    const others = button('', () => navigate(2), 'model-link-card'); others.dataset.otherModels = '';
    others.append(element('span', '', 'Другие модели'), element('span', 'model-chevron', '›'));
    const header = element('div', 'quick-model-header');
    header.append(element('h3', '', 'Быстрые модели'));
    const customize = button('Настроить быстрые модели', () => { quickEditorOpen = !quickEditorOpen; build(); }, 'quick-model-customize');
    customize.dataset.customizeQuick = ''; customize.setAttribute('aria-expanded', String(quickEditorOpen));
    customize.disabled = !preferencesReady; header.append(customize);
    quick.append(header, primary);
    if (quickEditorOpen) quick.append(quickEditor());
    quick.append(footnote, others);
    if (onSettings) quick.append(button('Настройки', guard(onSettings), 'model-settings-link'));
    buildOther(); updateEffortLabel();
    const current = getModel(normalizeModel(selected, currentPlan, routing), routing);
    for (const id of ['modelLabel', 'studioModelLabel']) if (document.getElementById(id)) document.getElementById(id).textContent = current?.name || 'Нет доступных моделей';
  }
  function buildOther() {
    other.replaceChildren();
    const tools = element('div', 'model-filter-tools'), tabs = element('div', 'model-family-tabs');
    tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Семейство моделей');
    for (const [value, label] of [['all','Все'], ['gemini','Gemini'], ['gpt','GPT'], ['claude','Claude'], ['other','Другие']]) {
      const tab = button(label, () => { family = value; for (const node of tabs.children) node.setAttribute('aria-pressed', String(node.dataset.modelFamily === family)); drawList(); }, 'model-family-tab');
      tab.dataset.modelFamily = value; tab.setAttribute('aria-pressed', String(value === family)); tabs.append(tab);
    }
    const searchLabel = element('label', 'model-search-label', 'Поиск модели'), search = element('input', 'local-search');
    search.type = 'search'; search.name = 'modelSearch'; search.placeholder = 'Название или ID модели'; search.maxLength = 200; search.value = query;
    search.autocomplete = 'off'; search.spellcheck = false; searchLabel.append(search);
    const count = element('p', 'model-results-count'); count.setAttribute('role', 'status'); count.setAttribute('aria-live', 'polite');
    const remaining = element('div', 'model-primary-card'); remaining.dataset.modelResults = '';
    function drawList() {
      const needle = query.trim().toLocaleLowerCase();
      const matches = fuzzyFilterList(MODELS.map(model => ({ ...model, locked: !isModelAvailable(model.id, currentPlan, routing), multiplier: modelMultiplier(model.id, currentPlan, routing) })).filter(model => family==='all'||(family==='other'?!['gemini','gpt','claude'].includes(model.family):model.family===family)).map(modelSearchItem),needle);
      remaining.replaceChildren(...matches.map(row)); count.textContent = 'Найдено: ' + matches.length;
      if (!matches.length) remaining.append(element('p', 'model-empty', 'Модели не найдены. Измените поиск или семейство.'));
    }
    search.oninput = () => { query = search.value; drawList(); };
    tools.append(tabs, searchLabel, count); other.append(tools, remaining); drawList();
  }

  function updateEffortLabel() {
    if (effortLabel) effortLabel.textContent = EFFORT_NAMES[effort] + ' ›';
    for (const id of ['effortLabel', 'studioEffortLabel']) {
      const node = document.getElementById(id);
      const label=id==='effortLabel'?(options.getDepth?normalizeDepth(options.getDepth()).toUpperCase():shortEffort(effort)):EFFORT_NAMES[effort];
      if(node&&node.textContent!==label)node.textContent=label;
    }
  }
  function renderEfforts() {
    // Preserve legacy handlers while main.js is updated in the next delivery.
    for (const item of effortPane.querySelectorAll('button:not([data-effort])')) {
      const text = item.textContent;
      if (/Низк/.test(text)) legacyEfforts.set('low', item);
      else if (/Средн/.test(text)) legacyEfforts.set('medium', item);
      else if (/Высок/.test(text)) legacyEfforts.set('high', item);
    }
    effortPane.replaceChildren();
    const card = element('div', 'model-primary-card');
    for (const [value, label] of Object.entries(EFFORT_NAMES)) {
      const choice = button(label + (effort === value ? ' ✓' : ''), guard(async () => {
        if (uid) await saveEffort(uid, value);
        if (onEffortChange) { await onEffortChange(value); effort = value; navigate(0); }
        else if (legacyEfforts.has(value)) { effort = value; legacyEfforts.get(value).click(); }
        else { effort = value; navigate(0); }
        if (!disposed) { updateEffortLabel(); renderEfforts(); }
      }), 'row');
      choice.dataset.effort = value; choice.setAttribute('aria-pressed', String(effort === value)); card.append(choice);
    }
    effortPane.append(card);
  }
  async function poll() {
    if (disposed || polling || !layer.classList.contains('open') || document.visibilityState === 'hidden') return;
    polling = true;
    try {
      if (options.getRouting) { const next = options.getRouting(); if (next !== routing) { routing = next; build(); } }
      if (planId() !== currentPlan) build();
      const status = options.getQuota ? await options.getQuota() : quota ? await quota.status() : null;
      if (disposed) return;
      if (status) {
        const windowRemaining = status.windowRemaining.toLocaleString('ru-RU'), weekRemaining = status.weekRemaining.toLocaleString('ru-RU');
        footnote.textContent = status.plan==='admin'?'Admin · Безлимит ∞ · бессрочно. Ограничения провайдера сохраняются.':`${status.bypass ? 'Предпросмотр · обход лимитов включён. ' : ''}В окне: ${windowRemaining} токенов · сброс через ${formatResetTime(status.windowResetInMs)}. За неделю осталось ${weekRemaining} · сброс через ${formatResetTime(status.weekResetInMs)}.`;
      } else footnote.textContent = 'Учёт токенов будет доступен после восстановления профиля.';
      updateEffortLabel();
    } catch { if (!disposed) footnote.textContent = 'Не удалось обновить учёт. Сохранённые лимиты будут проверены перед отправкой.'; }
    finally { polling = false; }
  }
  function stop() { clearInterval(timer); timer = undefined; }
  function start() { stop(); renderEfforts(); void poll(); timer = setInterval(() => { void poll(); }, 1000); }
  const labelObserver = new MutationObserver(updateEffortLabel);
  if ($('#effortLabel')) labelObserver.observe($('#effortLabel'), { childList: true, characterData: true, subtree: true });
  const unwatch = watchSession(() => { if (!disposed && planId() !== currentPlan) { build(); void poll(); } });
  layer.addEventListener('fed-open', start); layer.addEventListener('fed-close', stop);
  build();
  async function refreshRouting() {
    if (!uid || options.routing !== undefined || options.getRouting) return;
    const version = ++routingVersion;
    try {
      const cached = await loadModelsRoutingCache(uid);
      if (disposed || version !== routingVersion) return;
      if (cached) { routing = cached; build(); }
      if (firebaseSession().user?.uid !== uid) return;
      unwatchRouting = watchModelsRouting(uid, (value, error) => {
        if (disposed || version !== routingVersion) return;
        if (error) { toast('Не удалось обновить модели; показан сохранённый каталог'); return; }
        if (value) { routing = value; build(); }
      });
      if (!cached) {
        const value = await readModelsRouting(uid);
        if (!disposed && version === routingVersion) { routing = value; build(); }
      }
    } catch { /* Offline UI keeps last cache; request authorization remains in KeyEngine. */ }
  }
  if (options.getRouting) { routing = options.getRouting(); build(); }
  void refreshRouting();
  if (uid) void (async () => {
    try {
      const settings = await loadSettings(uid);
      if (disposed) return;
      userSlots = settings.quickModels ?? readQuickModelsSnapshot(uid, routing);
      effort = effortValue(settings.effort !== 'medium' ? settings.effort : options.getEffort?.() ?? settings.effort);
    } catch { /* Keep the per-user snapshot while encrypted settings are unavailable. */ }
    if (!disposed) { preferencesReady = true; build(); renderEfforts(); }
  })();
  activePicker = { renderEfforts, dispose() {
    disposed = true; routingVersion++; unwatchRouting?.(); stop(); unwatch(); ownedQuota?.dispose(); labelObserver.disconnect();
    layer.removeEventListener('fed-open', start); layer.removeEventListener('fed-close', stop);
  } };
  if (layer.classList.contains('open')) start();
  return activePicker;
}

const historyCache=new WeakMap();
export function commitHistoryList(container,owner,signature,render,update){
 const previous=historyCache.get(container);
 if(!previous||previous.owner!==owner||previous.signature!==signature){const fragment=document.createDocumentFragment();render(fragment);container.replaceChildren(fragment);historyCache.set(container,{owner,signature});}
 update?.(container);
}
function mountEffortPortal(){
 const panel=document.getElementById('depthPopover'),composer=document.getElementById('composer');if(!panel||!composer)return ()=>{};
 const home=panel.parentNode,marker=document.createComment('effort portal home');home.insertBefore(marker,panel);panel.classList.add('effort-popover');document.body.appendChild(panel);
 let frame=0;
 function position(){frame=0;if(!panel.classList.contains('is-open'))return;const r=composer.getBoundingClientRect();panel.style.left=r.left+'px';panel.style.width=r.width+'px';panel.style.bottom=Math.max(8,innerHeight-r.bottom)+'px';panel.style.minHeight=Math.max(152,r.height)+'px';}
 function queue(){if(!frame&&panel.classList.contains('is-open'))frame=requestAnimationFrame(position);}
 const observer=new MutationObserver(queue);observer.observe(panel,{attributes:true,attributeFilter:['class']});const resize=new ResizeObserver(queue);resize.observe(composer);window.addEventListener('resize',queue);window.visualViewport?.addEventListener('resize',queue);window.visualViewport?.addEventListener('scroll',queue);
 return ()=>{cancelAnimationFrame(frame);observer.disconnect();resize.disconnect();window.removeEventListener('resize',queue);window.visualViewport?.removeEventListener('resize',queue);window.visualViewport?.removeEventListener('scroll',queue);panel.classList.remove('effort-popover');for(const key of ['left','width','bottom','min-height'])panel.style.removeProperty(key);if(marker.parentNode)marker.replaceWith(panel);else home.appendChild(panel);};
}
// Role badge is deliberately independent of the paid Admin package.
export function renderSidebarProfile(snapshot=firebaseSession()){
 const badge=document.getElementById('sideRoleBadge');if(!badge)return;
 const admin=hasAdminAccess(snapshot.profile,snapshot.user)&&!snapshot.profile?.disabled;
 badge.hidden=!admin;badge.textContent='ADMIN';
 const plan=document.getElementById('sidePlan');if(plan){plan.hidden=admin;plan.setAttribute('aria-label','Тариф '+(plan.textContent||''));}
 const adminButton=document.getElementById('sideAdmin');adminButton?.setAttribute('aria-label','Админ-панель');adminButton?.setAttribute('title','Админ-панель');
}
function mountDrawerActions(){
 const events=new AbortController();
 const pairs=[['drawerGitPull','studioGitPull'],['drawerGitPush','studioGitPush']];
 function sync(){for(const [proxyId,targetId]of pairs){const proxy=document.getElementById(proxyId),target=document.getElementById(targetId);if(proxy)proxy.disabled=!target||target.disabled;}}
 for(const [proxyId,targetId]of pairs)document.getElementById(proxyId)?.addEventListener('click',()=>{const target=document.getElementById(targetId);if(target&&!target.disabled){target.click();sync();}},{signal:events.signal});
 const observer=new MutationObserver(sync),studio=document.getElementById('studio');if(studio)observer.observe(studio,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled']});
 window.addEventListener('klee-mode-change',sync,{signal:events.signal});sync();
 return ()=>{events.abort();observer.disconnect();};
}
export function createUI() {
  const stack = [], timers = new Map(), cleanups = [];
  cleanups.push(mountDrawerActions());
  cleanups.push(mountEffortPortal());
  const drawer=document.getElementById('sidebar');drawer.inert=!drawer.classList.contains('open');drawer.setAttribute('aria-hidden',String(drawer.inert));
  const tokens=mountTokenPopover();cleanups.push(()=>tokens.dispose());
  const modelLabel=startupStep('model-label',()=>mountModelLabel());cleanups.push(()=>modelLabel?.dispose());
  const motion=startupStep('motion',()=>mountMotion());cleanups.push(()=>motion?.dispose());
  const chatClearance=startupStep('chat-clearance',()=>mountChatClearance());cleanups.push(()=>chatClearance?.dispose());
  const liquidGlass=startupStep('liquid-glass',()=>mountLiquidGlass({refraction:true}));cleanups.push(()=>liquidGlass?.dispose());
  let modelPane = 0;
  const lock = () => {document.body.classList.toggle('lock', stack.length > 0 || $('#sidebar').classList.contains('open'));window.dispatchEvent(new Event('klee-overlay'));};
  let drawerTimer;
  function closeDrawer() {drawer.inert=true;drawer.setAttribute('aria-hidden','true');if(drawer.contains(document.activeElement))document.getElementById('btnMenu')?.focus({preventScroll:true});clearTimeout(drawerTimer);$('#sidebar').classList.remove('open','is-open','is-dragging');$('#sidebar').style.transform='';$('#scrim').classList.remove('on');lock();drawerTimer=setTimeout(()=>{document.body.classList.remove('drawer-open');window.dispatchEvent(new Event('klee-drawer'));},matchMedia('(prefers-reduced-motion: reduce)').matches?0:280);}
  function openDrawer() {const surface=drawer.querySelector('.sidebar-panel');if(surface)surface.scrollTop=0;drawer.inert=false;drawer.setAttribute('aria-hidden','false');renderSidebarProfile();clearTimeout(drawerTimer);document.body.classList.add('drawer-open');$('#sidebar').style.transform='';$('#sidebar').classList.remove('is-dragging');$('#sidebar').classList.add('open','is-open');$('#scrim').classList.add('on');window.dispatchEvent(new Event('klee-drawer'));lock();}
  cleanups.push(()=>{clearTimeout(drawerTimer);document.body.classList.remove('drawer-open');});
  function closeLayer(id, immediate = false) {
    const layer = document.getElementById(id); if (!layer) return;
    const index = stack.indexOf(id); if (index >= 0) stack.splice(index, 1);
    layer.classList.remove('show'); layer.querySelector('.sheet')?.style.removeProperty('transform');
    clearTimeout(timers.get(id));
    if(id==='layerAttach'){document.getElementById('btnPlus')?.classList.remove('attach-open');document.getElementById('btnPlus')?.setAttribute('aria-expanded','false');}
    layer.dispatchEvent(new Event('fed-close'));
    if (id === 'layerPreview') { $('#previewFrame').onload = null; $('#previewFrame').src = 'about:blank'; }
    if (immediate) layer.classList.remove('open');
    else timers.set(id, setTimeout(() => { layer.classList.remove('open'); timers.delete(id); }, id==='layerAttach'?280:320));
    lock();
  }
  function openLayer(id) {
    if(document.querySelector('#voicePanel.is-open'))document.querySelector('#voiceCancel')?.click();
    if(document.querySelector('#depthPopover.is-open'))document.querySelector('#depthClose')?.click();
    const layer = document.getElementById(id); if (!layer) throw new Error('Экран не найден: ' + id);
    closeDrawer(); clearTimeout(timers.get(id));
    const existing = stack.indexOf(id); if (existing >= 0) stack.splice(existing, 1);
    if(id==='layerSettings'||id.startsWith('layerAdmin')||id==='layerUserEditor')layer.classList.add('opaque-screen');
    if(id==='layerAttach'){positionAttachmentMenu();const plus=document.getElementById('btnPlus');plus.classList.add('attach-open');plus.setAttribute('aria-expanded','true');}
    stack.push(id); layer.style.zIndex = String(150 + stack.length); layer.classList.add('open');
    requestAnimationFrame(() => { if (stack.includes(id)) layer.classList.add('show'); });
    layer.dispatchEvent(new Event('fed-open'));
    lock();
  }
  function setModelPane(index) {
    if (![0, 1, 2].includes(index)) return;
    if (index === 1) activePicker?.renderEfforts();
    modelPane = index;
    $('#layerModel .sheet').classList.toggle('model-nested', index !== 0); $('#modelTrack').style.transform = `translateX(${-100 * index}%)`;
    $('#modelBack').classList.toggle('hidden', index === 0);
    const pane = [$('#paneQuick'), $('#paneEffort'), $('#paneOther')][index];
    $('#modelWrap').style.height = pane.scrollHeight + 'px';
    for (const [position, node] of [$('#paneQuick'), $('#paneEffort'), $('#paneOther')].entries()) { node.inert = position !== index; node.setAttribute('aria-hidden', String(position !== index)); }
    $('#layerModel .sheet-body').scrollTop = 0;
    $('#modelTitle').textContent = ['Выбрать модель', 'Усилия', 'Другие модели'][index];
  }
  const paneObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if ($('#layerModel').classList.contains('open')) {
      const pane = [$('#paneQuick'), $('#paneEffort'), $('#paneOther')][modelPane];
      $('#modelWrap').style.height = pane.scrollHeight + 'px';
    }
  });
  for (const pane of [$('#paneQuick'), $('#paneEffort'), $('#paneOther')]) paneObserver?.observe(pane);
  cleanups.push(() => paneObserver?.disconnect());
  function closeAll() {
    for (const id of [...stack]) closeLayer(id, true);
    for (const timer of timers.values()) clearTimeout(timer); timers.clear();
    document.querySelectorAll('.layer.open').forEach(layer => layer.classList.remove('open', 'show'));
    closeDrawer(); setModelPane(0);
  }
  function createLayer(id, title) {
    if (document.getElementById(id)) throw new Error('Повторный ID слоя');
    const layer = element('div', 'layer'); layer.id = id;
    const adminPage=(id.startsWith('layerAdmin')&&id!=='layerAdminCode')||['layerUserEditor','layerPayments','layerAudit','layerCreateUser'].includes(id);if(adminPage)layer.classList.add('admin-subscreen');
    const scrim = element('div', 'scrim'); scrim.dataset.close = '';
    const sheet = element('div', 'sheet');
    const grab = element('div', 'sheet-grab'); grab.append(element('i'));
    const head = element('div', 'sheet-head'); head.append(element('div', 'sheet-title', title));
    const close = button('×', () => closeLayer(id), 'sheet-x'); close.setAttribute('aria-label',adminPage?'Назад':'Закрыть');if(adminPage){close.textContent='←';close.classList.add('klee-liquid-glass');}head.append(close);
    const body = element('div', 'sheet-body'); sheet.append(grab, head, body); layer.append(scrim, sheet); document.body.append(layer);
    return { layer, body, remove: () => { closeLayer(id, true); layer.remove(); } };
  }
  function click(event) {
    const attach=document.getElementById('layerAttach');if(attach?.classList.contains('open')&&!event.target.closest('#layerAttach,#btnPlus'))closeLayer('layerAttach');
    const close = event.target.closest('[data-close]');
    if (close) { const layer = close.closest('.layer'); if (layer) closeLayer(layer.id); }
  }
  const modelNavigate = event => setModelPane(event.detail);
  $('#layerModel').addEventListener('fed-model-navigate', modelNavigate);
  cleanups.push(() => $('#layerModel').removeEventListener('fed-model-navigate', modelNavigate));
  document.addEventListener('click', click); cleanups.push(() => document.removeEventListener('click', click));
  const removeBack = backDispatcher.register(() => {
    const top = stack.at(-1);
    if (top === 'layerModel' && modelPane > 0) { setModelPane(0); return true; }
    if (top) { closeLayer(top); return true; }
    if ($('#sidebar').classList.contains('open')) { closeDrawer(); return true; }
    return false;
  }, 100);
  cleanups.push(removeBack);
  const menu = () => openDrawer(), scrim = () => closeDrawer(), back = () => setModelPane(0);
  $('#btnMenu').addEventListener('click', menu); $('#scrim').addEventListener('click', scrim); $('#modelBack').addEventListener('click', back);
  cleanups.push(() => { $('#btnMenu').removeEventListener('click', menu); $('#scrim').removeEventListener('click', scrim); $('#modelBack').removeEventListener('click', back); });
  let gesture;
  function pointerDown(event) {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const grab = event.target.closest('.sheet-grab');
    if (grab) { const sheet = grab.closest('.sheet'); gesture = { type: 'sheet', sheet, layer: sheet.closest('.layer'), startX: event.clientX, startY: event.clientY, time: performance.now(), dy: 0 }; grab.setPointerCapture?.(event.pointerId); }
    else if (event.clientX < 20 && !stack.length && !$('#sidebar').classList.contains('open')) gesture = { type: 'edge', startX: event.clientX, startY: event.clientY, time: performance.now(), dx: 0,width:$('#sidebar').offsetWidth };
  }
  function pointerMove(event) {
    if (!gesture) return;
    if (gesture.type === 'sheet') {
      gesture.dy = event.clientY - gesture.startY;
      const delta = gesture.dy > 0 ? gesture.dy : gesture.dy * 0.15;
      gesture.sheet.classList.add('dragging'); gesture.sheet.style.transform = `translateY(${delta}px)`;
    } else {
      const dx = event.clientX - gesture.startX, dy = event.clientY - gesture.startY;
      if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx)) { gesture = null; return; }
      gesture.dx = Math.max(0, dx);
      document.body.classList.add('drawer-open');$('#sidebar').classList.add('is-dragging');$('#sidebar').style.transform = `translate3d(${Math.min(0, gesture.dx - gesture.width)}px,0,0)`;
    }
  }
  function pointerUp(event) {
    if (!gesture) return;
    const current = gesture; gesture = null;
    if (current.type === 'sheet') {
      current.sheet.classList.remove('dragging'); current.sheet.style.transform = '';
      if (event.type !== 'pointercancel' && (current.dy > current.sheet.offsetHeight * 0.25 || (current.dy > 20 && current.dy / Math.max(1, performance.now() - current.time) > 0.65))) closeLayer(current.layer.id);
    } else {
      $('#sidebar').style.transform = '';$('#sidebar').classList.remove('is-dragging');document.body.classList.remove('drawer-open');
      if (event.type !== 'pointercancel' && current.dx > 25 && (current.dx > $('#sidebar').offsetWidth * 0.25 || current.dx / Math.max(1, performance.now() - current.time) > 0.65)) openDrawer();
    }
  }
  for (const [name, handler] of [['pointerdown', pointerDown], ['pointermove', pointerMove], ['pointerup', pointerUp], ['pointercancel', pointerUp]]) {
    document.addEventListener(name, handler, { passive: true }); cleanups.push(() => document.removeEventListener(name, handler));
  }
  return { syncSidebarProfile:renderSidebarProfile, closeTokens:tokens.close, openLayer, closeLayer, closeAll, openDrawer, closeDrawer, createLayer, setModelPane, toast,
    dispose() { activePicker?.dispose(); activePicker = undefined; closeAll(); for (const cleanup of cleanups) cleanup(); } };
}

let mermaidLoading;
async function loadMermaid() {
  if (window.mermaid) return window.mermaid;
  if (!mermaidLoading) mermaidLoading = new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = './vendor/mermaid.min.js';
    script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(new Error('Mermaid не запущен'));
    script.onerror = () => { mermaidLoading = null; script.remove(); reject(new Error('Не удалось загрузить локальный Mermaid')); };
    document.head.append(script);
  });
  return mermaidLoading;
}
let quizLoading;
function quizHost(source,key,onReview,reuse=[]){
 const host=reuse.find(n=>n._quizKey===key&&n._quizSource===source)||element('section','klee-quiz-host klee-liquid-glass');host.dataset.kleeQuiz='';
 if(host._quizSource===source&&host._quizReady)return host;
 host._quizSource=source;host._quizKey=key;host.textContent='Составляю вопросы…';host.setAttribute('aria-label','Интерактивные вопросы');
 quizLoading??=import('./quiz-widget.js').catch(error=>{quizLoading=null;throw error;});
 void quizLoading.then(({mountQuiz})=>{if(!host.isConnected||host._quizSource!==source||host._quizReady)return;try{host._quizWidget=mountQuiz(host,source,{sessionKey:key,onReview,onError:error=>toast(error.message)});host._quizReady=true;}catch(error){host.replaceChildren(element('p','klee-rich-note','Не удалось прочитать тест: '+error.message));const pre=element('pre','klee-quiz-fallback'),code=element('code','',source);pre.append(code);host.append(pre);host._quizReady=true;}}).catch(error=>{if(host.isConnected)host.textContent='Не удалось загрузить вопросы: '+error.message;});return host;
}
function tableShells(container){for(const table of container.querySelectorAll('table')){if(table.closest('.klee-table-card'))continue;const card=element('section','klee-table-card klee-liquid-glass'),bar=element('div','klee-table-toolbar'),scroll=element('div','klee-table-scroll'),status=element('p','klee-table-status');status.setAttribute('role','status');
 table.before(card);card.append(bar,scroll,status);scroll.append(table);scroll.tabIndex=0;scroll.setAttribute('aria-label','Таблица, горизонтальная прокрутка');
 for(const [action,label]of [['copy','Копировать'],['docx','Word (.docx)'],['xlsx','Excel (.xlsx)'],['csv','CSV'],['expand','Развернуть']]){const b=button(label,()=>{b.disabled=true;status.textContent='Подготовка…';void import('./table-export.js').then(module=>module.tableAction(table,action,{onError:error=>toast(error.message)})).then(result=>{status.textContent=action==='copy'?(result?'Скопировано: HTML и TSV':'Скопирован TSV; HTML недоступен в браузере'):action==='expand'?'':'Файл передан на сохранение';}).catch(error=>{status.textContent=error.message;toast(error.message);}).finally(()=>b.disabled=false);},'klee-rich-button');b.dataset.tableAction=action;bar.append(b);}
 }}
function streamQuizBody(node,text,options){const parts=splitQuizBlocks(text,{streaming:true}),previous=node.richParts||[];if(!node.richParts)node.body.replaceChildren();const current=[];
 let quizNumber=0;parts.forEach((part,index)=>{let item=previous[index];const kind=part.type,quizKey=kind==='quiz'?options.sessionKey+':'+quizNumber++:'';if(!item||item.type!==kind){if(item)item.node.remove();const n=kind==='quiz'?quizHost(part.text,quizKey,options.onQuizReview):element(kind==='pending'?'section':'span',kind==='pending'?'klee-quiz-pending klee-liquid-glass':'');if(kind==='pending'){n.textContent='Составляю вопросы…';n.setAttribute('role','status');}item={type:kind,node:n,text:''};node.body.append(n);}if(kind==='quiz'&&item.text===''){item.text=part.text;}if(kind==='markdown'){if(part.text.startsWith(item.text)){const delta=part.text.slice(item.text.length);if(delta){if(!item.leaf){item.leaf=document.createTextNode('');item.node.append(item.leaf);}item.leaf.appendData(delta);}}else{item.node.textContent=part.text;item.leaf=item.node.firstChild;}item.text=part.text;}current.push(item);});for(const item of previous.slice(parts.length))item.node.remove();node.richParts=current;node.renderedContent=text;node.liveText=true;
}
const markdownCache = new WeakMap();
export function renderMarkdown(container, text, { preview,onQuizReview=async()=>{},sessionKey='message' } = {}) {
  if (markdownCache.get(container) === text) return;
  const reuse=[...container.querySelectorAll('[data-klee-quiz]')].filter(n=>n._quizSource!==undefined);
  const scrolls = [...container.querySelectorAll('pre')].map(pre => pre.scrollLeft);
  const html = parseMarkdown(text);
  container.innerHTML = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'iframe', 'style', 'script', 'form', 'input', 'button', 'textarea'], FORBID_ATTR: ['style'] });
  markdownCache.set(container, text);
  for (const link of container.querySelectorAll('a')) {
    const href = link.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) link.removeAttribute('href');
    link.target = '_blank'; link.rel = 'noopener noreferrer';
  }
  let quizIndex=0;tableShells(container);
  for (const [index, pre] of [...container.querySelectorAll('pre')].entries()) {
    const code = pre.querySelector('code'); if (!code) continue;
    const source = code.textContent, language = [...code.classList].find(value => value.startsWith('language-'))?.slice(9) || '';
    if(language==='klee-quiz'){pre.replaceWith(quizHost(source,sessionKey+':'+quizIndex++,onQuizReview,reuse));continue;}
    if(source.length<100000){const highlight=hljs=>{if(!code.isConnected||code.textContent!==source)return;try{code.innerHTML=language&&hljs.getLanguage(language)?hljs.highlight(source,{language}).value:hljs.highlightAuto(source).value;}catch{code.textContent=source;}};if(highlighter)highlight(highlighter);else void loadHighlighter().then(highlight).catch(()=>{});}
    const actions = element('div', 'code-actions');actions.append(element('span','code-language',language||'text'));
    actions.append(button('Копировать', guard(async () => { await copyText(source); toast('Скопировано'); }), 'mini'));
    if(preview&&language==='mermaid')void loadMermaid().catch(()=>{});
    if (preview && language === 'mermaid') actions.append(button('Диаграмма', guard(async () => { const mermaid = await loadMermaid(); mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false }, theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default' }); const result = await mermaid.render('mermaid-' + crypto.randomUUID(), source); preview(DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['foreignObject', 'script'] })); }), 'mini'));
    if (preview) actions.append(button('На весь экран', () => preview('<pre style="white-space:pre-wrap;font:14px monospace">' + source.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;') + '</pre>'), 'mini'));
    if(preview&&['css','js','javascript'].includes(language))actions.append(button('Запустить',()=>preview(language==='css'?'<style>'+source+'</style><main>CSS preview</main>':'<script>'+source.replaceAll('</script','<\\/script')+'</script>'),'mini'));
    if (preview && ['html', 'svg', 'xml'].includes(language)) actions.append(button('Открыть', () => preview(source), 'mini'));
    if(source.split('\n').length>16){const details=element('details','code-fold'),summary=element('summary'),label=element('span','code-fold-label','Развернуть ('+source.split('\n').length+' строк)');summary.append(label);details.addEventListener('toggle',()=>{label.textContent=(details.open?'Свернуть':'Развернуть')+' ('+source.split('\n').length+' строк)';});pre.before(details);details.append(summary,pre);}
    if(preview&&['html','svg','mermaid','javascript','js','css'].includes(language)){const artifact=element('section','chat-artifact klee-liquid-glass');artifact.append(element('strong','',language==='mermaid'?'Диаграмма':'Интерактивный артефакт'),element('span','klee-rich-note',language.toUpperCase()),button('Открыть',guard(async()=>{if(language==='mermaid'){const m=await loadMermaid();m.initialize({startOnLoad:false,securityLevel:'strict'});const result=await m.render('artifact-'+crypto.randomUUID(),source);preview(DOMPurify.sanitize(result.svg,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject','script']}));}else if(language==='css')preview('<style>'+source+'</style><main>CSS preview</main>');else if(['js','javascript'].includes(language))preview('<script>'+source.replaceAll('</script','<\\/script')+'</script>');else preview(source); }),'klee-rich-button'));(pre.closest('details')||pre).after(artifact);}
    const fold=pre.closest('details.code-fold');if(fold){fold.querySelector('summary').append(actions);actions.addEventListener('click',e=>e.stopPropagation());}else pre.prepend(actions); pre.scrollLeft = scrolls[index] || 0;
  }
  if(container.querySelector('[data-klee-math]'))void import('./math-render.js').then(({renderMath})=>{if(container.isConnected&&markdownCache.get(container)===text)renderMath(container);}).catch(()=>{});
}
let previewNonce='',previewSource='',previewLines=[],consoleErrors=0;
function configurePreview(source,nonce){previewNonce=nonce;previewSource=source;previewLines=[];consoleErrors=0;const area=document.getElementById('previewCode'),log=document.getElementById('previewConsoleLog');if(area)area.textContent=source;if(log)log.textContent='';const count=document.getElementById('previewErrorCount');if(count)count.textContent='0';const toggle=document.getElementById('previewToggle');if(toggle){toggle.textContent='Код';toggle.onclick=()=>{const showing=area.hidden;area.hidden=!showing;document.getElementById('previewFrame').hidden=showing;toggle.textContent=showing?'Результат':'Код';};area.hidden=true;document.getElementById('previewFrame').hidden=false;}const fix=document.getElementById('previewFix');if(fix)fix.onclick=()=>window.dispatchEvent(new CustomEvent('klee-preview-fix',{detail:{errors:previewLines.filter(x=>x.level==='error').slice(-10),source:previewSource.slice(0,24000)}}));}
if(typeof window!=='undefined')window.addEventListener('message',event=>{const frame=document.getElementById('previewFrame'),data=event.data;if(!frame||event.source!==frame.contentWindow||data?.type!=='klee-console'||data.nonce!==previewNonce||!['log','warn','error'].includes(data.level)||typeof data.text!=='string'||previewLines.length>=200)return;const line={level:data.level,text:data.text.slice(0,2000)};previewLines.push(line);if(line.level==='error')consoleErrors++;const count=document.getElementById('previewErrorCount');if(count)count.textContent=String(consoleErrors);const log=document.getElementById('previewConsoleLog');if(log)log.append(element('div','console-'+line.level,line.level+': '+line.text));});
const NativeArtifacts = registerPlugin('FedArtifacts');
export function previewArtifact(source, ui, {embedded=false}={}) {
  if (new TextEncoder().encode(source).length > 400000) throw new Error('Интерактивный preview ограничен 400 КБ');
  if (Capacitor.isNativePlatform()&&!embedded) { void NativeArtifacts.open({ html: source,dark:document.documentElement.dataset.theme==='dark' }).catch(error => toast(error.message)); return; }
  const restart=$('#previewRestart');if(restart)restart.onclick=()=>previewArtifact(source,ui,{embedded});
  const frame = $('#previewFrame'), nonce = crypto.randomUUID();configurePreview(source,nonce);
  frame.setAttribute('sandbox', 'allow-scripts'); frame.removeAttribute('srcdoc');
  frame.onload = () => { frame.contentWindow.postMessage({ type: 'fed-artifact', nonce, html: source }, '*'); frame.onload = null; };
  frame.src = './artifact-runner.html#' + nonce; ui.openLayer('layerPreview');
}

export class ChatView {
  #nodes = new Map(); #welcome; #callbacks; #ui; #timer; #pending; #lastRender = 0; #follow = true; #touchY = null; #down; #search; #menu; #streamLayout=''; #sendStreaming; #events=new AbortController(); #richChatId; #refreshDown; #downObserver; #thinkingNodes=new Set(); #thinkingFrame=0; #thinkingLastTick=0;
  constructor(ui, callbacks) {
    this.#ui = ui; this.#callbacks = callbacks; this.#welcome = $('#welcome');
    document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(this.#thinkingFrame);this.#thinkingFrame=0;}else this.#scheduleThinking();},{signal:this.#events.signal});
    window.addEventListener('klee-mode-change',()=>{if(document.getElementById('chatPage')?.inert){cancelAnimationFrame(this.#thinkingFrame);this.#thinkingFrame=0;}else this.#scheduleThinking();},{signal:this.#events.signal});
    const scroller=$('#messages');
    this.#search=mountChatSearch({onNavigate:()=>{this.#follow=false;}});
    scroller.addEventListener('wheel',event=>{if(event.deltaY<0)this.#follow=false;},{passive:true,signal:this.#events.signal});
    scroller.addEventListener('touchstart',event=>{this.#touchY=event.touches[0]?.clientY??null;},{passive:true,signal:this.#events.signal});
    scroller.addEventListener('touchmove',event=>{const y=event.touches[0]?.clientY;if(this.#touchY!==null&&y>this.#touchY+2)this.#follow=false;this.#touchY=y??null;},{passive:true,signal:this.#events.signal});
    const down=this.#down=button('',()=>{this.#follow=true;scroller.scrollTo({top:scroller.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});},'chat-scroll-down klee-liquid-glass');
    down.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v16m-6-6 6 6 6-6"/></svg>';down.setAttribute('aria-label','К последнему сообщению');document.body.append(down);
    const composer=document.querySelector('.composerWrap');const measureDown=()=>{if(composer){const rect=composer.getBoundingClientRect();down.style.setProperty('--composer-h',Math.max(0,innerHeight-rect.top)+'px');}};
    this.#refreshDown=()=>{const gap=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight,show=gap>250;down.classList.toggle('is-visible',show);down.setAttribute('aria-hidden',String(!show));down.tabIndex=show?0:-1;};
    if(typeof ResizeObserver==='function'&&composer){this.#downObserver=new ResizeObserver(measureDown);this.#downObserver.observe(composer);}window.addEventListener('resize',measureDown,{passive:true,signal:this.#events.signal});window.visualViewport?.addEventListener('resize',measureDown,{passive:true,signal:this.#events.signal});measureDown();this.#refreshDown();
    scroller.addEventListener('scroll',()=>{const gap=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight;this.#follow=gap<60;this.#refreshDown();const header=document.querySelector('#chatScreen .topwrap');if(header)header.style.setProperty('--scroll-fade',String(Math.min(1,scroller.scrollTop/100)));},{passive:true,signal:this.#events.signal});
  }
  clear() { cancelAnimationFrame(this.#thinkingFrame);this.#thinkingFrame=0;this.#thinkingNodes.clear();window.dispatchEvent(new Event('klee-rich-close'));this.#events.abort();this.#downObserver?.disconnect();this.#refreshDown=null;this.#menu?.close();this.#streamLayout='';this.#down?.remove();this.#search?.dispose();this.#follow=true; cancelAnimationFrame(this.#timer);this.#timer = null; this.#pending = null; for (const node of this.#nodes.values()){for(const url of node.imageUrls||[])URL.revokeObjectURL(url);node.root.remove();} this.#nodes.clear(); for (const extra of $('#chatInner').querySelectorAll('.context-divider,.context-working')) extra.remove(); this.#welcome.classList.remove('hidden');$('#welcomeGlow')?.classList.remove('hidden');$('#chatScreen').classList.add('welcome-is-empty'); }
  #drawThinking(node,now=performance.now()){
    const message=node.message,active=message.role==='assistant'&&thinkingIsActive(message),elapsed=thinkingElapsed(message,now),hasThought=!!message.thinking;
    if(active)this.#thinkingNodes.add(node);else this.#thinkingNodes.delete(node);
    const seconds=elapsed===null?'':thinkingSeconds(elapsed,{live:active});
    const meta=message.role==='assistant'?assistantLabel(message)+(!active&&!hasThought&&elapsed>800?' · Думал '+seconds+' с':''):'';
    const summary=active?'Думает · '+seconds+' с':'Размышления'+(elapsed!==null?' · '+seconds+' с':'');
    if(node.meta.textContent!==meta)node.meta.textContent=meta;
    if(node.summary.textContent!==summary)node.summary.textContent=summary;
    node.thinking.classList.toggle('hidden',!hasThought&&!active);
  }
  #scheduleThinking(){
    if(this.#thinkingFrame||!this.#thinkingNodes.size||document.hidden||document.getElementById('chatPage')?.inert)return;
    this.#thinkingFrame=requestAnimationFrame(now=>{
      this.#thinkingFrame=0;
      if(now-this.#thinkingLastTick>=100){
        this.#thinkingLastTick=now;
        for(const node of this.#thinkingNodes){if(!node.root.isConnected||!thinkingIsActive(node.message)){this.#thinkingNodes.delete(node);continue;}this.#drawThinking(node,now);}
      }
      this.#scheduleThinking();
    });
  }
  #showMore(node){
    if(!node)return;this.#menu?.close();const message=node.message,anchor=node.actions.querySelector('[data-message-action=more]')||node.body;
    const entries=[{label:'Копировать',run:()=>copyText(message.content)},{label:'Ответвить чат',run:()=>this.#callbacks.branch?.(message.id)},{label:'Озвучить',run:()=>speakVoice(message.content)},{label:'Стоп TTS',run:()=>stopVoice()},{label:'Сохранить ответ (.md)',run:()=>saveBlob(new Blob([message.content],{type:'text/markdown;charset=utf-8'}),'answer-'+message.id+'.md')},...(message.role==='assistant'?[{label:'Сохранить в Word (.docx)',run:async()=>{const {exportAnswerDocx}=await import('./docx-export.js');await exportAnswerDocx(message.content,'Ответ klee');}}]:[]),{label:'Удалить',danger:true,run:async()=>{if(confirm('Удалить сообщение? Контекстная память будет сброшена.'))await this.#callbacks.deleteMessage?.(message.id);}}];
    if(message.role==='assistant')entries.shift();this.#menu=createActionPopover(anchor,entries,{onError:error=>toast(error.message)});
  }
  render(snapshot) {
    if(snapshot.streaming&&typeof requestAnimationFrame==='function'){
      this.#pending=snapshot;
      if(!this.#timer)this.#timer=requestAnimationFrame(()=>{this.#timer=null;const value=this.#pending;this.#pending=null;if(value)this.#renderNow(value);});
      return;
    }
    if(this.#timer)cancelAnimationFrame(this.#timer);this.#timer=null;this.#pending=null;this.#renderNow(snapshot);
  }
  #renderNow(snapshot) {
    this.#lastRender = performance.now();
    if(this.#richChatId!==snapshot.chat?.id){window.dispatchEvent(new Event('klee-rich-close'));this.#richChatId=snapshot.chat?.id;}
    const scroller = $('#messages'), follow = this.#follow;
    const tail=snapshot.messages.at(-1),layoutKey=[snapshot.chat?.id,snapshot.messages.length,snapshot.streaming,tail?.id].join(':');
    const fast=snapshot.streaming&&['answering','thinking'].includes(tail?.phase)&&this.#streamLayout===layoutKey;this.#streamLayout=layoutKey;
    const visibleMessages=fast?[tail]:snapshot.messages;
    if(!fast){$('#chatInner').classList.toggle('long-chat',snapshot.messages.length>30);}
    const ids = fast?null:new Set(snapshot.messages.map(message => message.id));
    if(!fast)for (const [id, node] of this.#nodes) if (!ids.has(id)) {for(const url of node.imageUrls||[])URL.revokeObjectURL(url);node.root.remove(); this.#nodes.delete(id); }
    if(!fast){this.#welcome.classList.toggle('hidden', snapshot.messages.length > 0);$('#welcomeGlow')?.classList.toggle('hidden',snapshot.messages.length>0);$('#chatScreen').classList.toggle('welcome-is-empty',snapshot.messages.length===0);}
    for (const originalMessage of visibleMessages) {
      const message=originalMessage.status==='error'&&originalMessage.content===originalMessage.error?{...originalMessage,content:''}:originalMessage;
      let node = this.#nodes.get(message.id);
      if (!node) {
        const root = element('article', 'msg ' + message.role); root.dataset.messageId = message.id;
        const body = element('div', message.role === 'user' ? 'bubble' : 'md');
        const thinking = element('details', 'thinking'); const summary = element('summary', 'thinking-summary', 'Размышления'); const thought = element('div', 'thinking-body'); thinking.append(summary, thought);
        const meta = element('div', 'ai-meta'); const status = element('div', 'notice');
        const files = element('div', 'files'), actions = element('div', 'message-actions');
        if (message.role === 'assistant') {
          const paths = {
            copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
            like: '<path d="M7 10H3v11h4M7 20h10a2 2 0 0 0 2-1.6l2-8A2 2 0 0 0 19 8h-6l1-4a2 2 0 0 0-4-1L7 10z"/>',
            edit: '<path d="m15 5 4 4M4 20l4-1L21 6l-4-4L4 15z"/>',
            more:'<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
            retry: '<path d="M20 7v5h-5M20 12a8 8 0 1 0-2 6M20 7l-3-3"/>'
          };
          const action = (id, label, handler) => {
            const control = button('', guard(handler), 'message-action');
            control.dataset.messageAction = id; control.title = label; control.setAttribute('aria-label', label);
            control.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[id] + '</svg>';
            return control;
          };
          actions.setAttribute('role', 'group'); actions.setAttribute('aria-label', 'Действия с ответом');
          actions.append(
            action('copy', 'Копировать', async () => { await copyText(node.message.content); toast('Скопировано'); }),
            action('like', 'Лайк', () => this.#callbacks.rate(message.id, node.message.rating === 1 ? 0 : 1)),
            action('edit', 'Изменить', () => this.#callbacks.edit(message.id)),
            action('retry', 'Повторить', () => this.#callbacks.regenerate(message.id)),
            action('more','Ещё',()=>this.#showMore(this.#nodes.get(message.id)))
          );
        }
        let hold,origin;const cancelHold=()=>clearTimeout(hold);
        root.addEventListener('pointerdown',event=>{if(event.button>0||event.target.closest('button,a,input,pre,summary'))return;origin={x:event.clientX,y:event.clientY};hold=setTimeout(()=>this.#showMore(this.#nodes.get(message.id)),450);},{passive:true});
        root.addEventListener('pointermove',event=>{if(origin&&Math.hypot(origin.x-event.clientX,origin.y-event.clientY)>10)cancelHold();},{passive:true});for(const name of ['pointerup','pointercancel','pointerleave'])root.addEventListener(name,cancelHold);
        const retry=actions.querySelector('[aria-label="Повторить"]');if(retry){let timer,suppress=false;retry.addEventListener('pointerdown',()=>{suppress=false;timer=setTimeout(()=>{suppress=true;this.#callbacks.modelRegenerate?.(message.id);},400);});for(const name of ['pointerup','pointercancel','pointerleave'])retry.addEventListener(name,()=>clearTimeout(timer));retry.addEventListener('click',event=>{if(suppress){event.stopImmediatePropagation();event.preventDefault();suppress=false;}},true);}
        root.append(meta, files, thinking, status, body, actions); $('#chatInner').append(root);
        node = { root, body, thinking, summary, thought, meta, status, actions, files, message }; this.#nodes.set(message.id, node);
      }
      node.message = message;
      const canContinue=message.id===snapshot.messages.at(-1)?.id&&message.content?.length>40&&['error','stopped','interrupted'].includes(message.status);
      if(canContinue&&!node.continueButton){node.continueButton=button('Продолжить ответ',guard(async()=>{if(window.confirm('Продолжение — новый платный запрос с текущим контекстом. Продолжить?'))await this.#callbacks.continueAnswer?.(message.id); }),'btn');node.root.append(node.continueButton);}if(node.continueButton)node.continueButton.hidden=!canContinue;
      const sourceKey=JSON.stringify(message.sources||[]);if(node.sourceKey!==sourceKey){node.sourceKey=sourceKey;node.sources?.remove();node.sources=element('div','web-sources');for(const source of message.sources||[]){try{const url=new URL(source.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;const link=element('a','web-source',url.hostname.replace(/^www\./,'')+'');link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.title=source.title||url.hostname;node.sources.append(link);}catch{}}node.root.insertBefore(node.sources,node.actions);}
      const diagnosticKey=JSON.stringify(message.searchDiagnostics||[]);if(node.diagnosticKey!==diagnosticKey){node.diagnosticKey=diagnosticKey;node.searchDetails?.remove();if(message.searchDiagnostics?.length){const details=element('details','web-search-diagnostics'),summary=element('summary','','Диагностика поиска'),text=element('pre','tiny');text.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';text.textContent=(message.searchQuery?'Поисковый запрос: '+message.searchQuery+'\n':'')+message.searchDiagnostics.map(r=>r.provider+': '+(r.status?'HTTP '+r.status+' · ':'')+r.outcome).join('\n');details.append(summary,text);node.root.insertBefore(details,node.actions);node.searchDetails=details;}}node.searchDetails?.classList.toggle('hidden',message.status==='streaming');
      if(message.searchError&&!node.searchFallback){const link=element('a','web-source','Открыть поиск в браузере');link.href='https://www.bing.com/search?q='+encodeURIComponent(message.searchQuery||'');link.target='_blank';link.rel='noopener noreferrer';node.searchFallback=link;node.root.insertBefore(link,node.actions);}node.searchFallback?.classList.toggle('hidden',!message.searchError);
      node.sources?.classList.toggle('hidden',message.status==='streaming'||!message.sources?.length);
      this.#drawThinking(node);
      const thoughtText=message.thinking||(thinkingIsActive(message)?'Ожидание первого текстового токена. Модель может не передавать содержимое размышлений.':'');
      if(node.renderedThinking!==thoughtText){node.renderedThinking=thoughtText;node.thought.textContent=thoughtText;}
      if (message.role === 'user') node.body.textContent = message.content;
      else if(message.status==='streaming'&&(node.richParts||/(?:^|\n) {0,3}(?:`{3,}|~{3,})klee-quiz(?:\s|$)/.test(message.content||''))){streamQuizBody(node,message.content||'',{sessionKey:(this.#callbacks.widgetOwner||'local')+':'+snapshot.chat?.id+':'+message.id,onQuizReview:text=>{if(!node.root.isConnected)throw new Error('Чат закрыт');return this.#callbacks.reviewQuiz?.(text,snapshot.chat?.id);}});}
      else if(message.status==='streaming'){
        const previous=node.renderedContent||'';
        if(!node.liveText||!message.content?.startsWith(previous)){node.body.replaceChildren();node.renderedContent='';node.liveText=true;}
        const delta=(message.content||'').slice(node.renderedContent?.length||0);
        if(delta){if(!node.textLeaf||!node.textLeaf.isConnected){node.textLeaf=document.createTextNode('');node.body.append(node.textLeaf);}node.textLeaf.appendData(delta);}
        node.renderedContent=message.content||'';
      }else if(node.liveText||node.renderedContent!==message.content){
        renderMarkdown(node.body,message.content||'',{preview:source=>previewArtifact(source,this.#ui),sessionKey:(this.#callbacks.widgetOwner||'local')+':'+snapshot.chat?.id+':'+message.id,onQuizReview:text=>{if(!node.root.isConnected)throw new Error('Чат закрыт');return this.#callbacks.reviewQuiz?.(text,snapshot.chat?.id);}});node.richParts=null;node.renderedContent=message.content;node.liveText=false;
      }
      if(node.attachmentKey!==JSON.stringify((message.attachments||[]).map(file=>({...file,dataUrl:undefined,hasInlineImage:!!file.dataUrl})))){
        node.attachmentKey=JSON.stringify((message.attachments||[]).map(file=>({...file,dataUrl:undefined,hasInlineImage:!!file.dataUrl})));
        for(const url of node.imageUrls||[])URL.revokeObjectURL(url);node.imageUrls=[];const imageVersion=node.attachmentKey;node.files.classList.toggle('image-grid',message.attachments?.some(isImageAttachment));
        node.files.replaceChildren(...(message.attachments||[]).map(file=>{
          const card=element('span','attachment-card');if(isImageAttachment(file))card.classList.add('image-attachment');
          const fileButton=button(file.name+(file.codeIndex?' · '+file.codeIndex.files+' файлов · '+file.codeIndex.totalLines.toLocaleString('ru-RU')+' строк кода':file.archive?' · архив':''),guard(()=>this.#callbacks.attachment(file)),'filechip');if(isImageAttachment(file)&&/^data:image\/jpeg;base64,/.test(file.previewDataUrl||'')&&file.previewDataUrl.length<=16*1024){const img=document.createElement('img');img.src=file.previewDataUrl;img.alt='';img.width=img.height=32;img.style.cssText='object-fit:cover;border-radius:7px;margin-right:6px;vertical-align:middle';fileButton.prepend(img);}card.append(fileButton);if(isImageAttachment(file)){card.append(element('small','attachment-size',((file.size||0)<1048576?Math.max(1,Math.round((file.size||0)/1024))+' КБ':((file.size||0)/1048576).toFixed(1)+' МБ')+(file.originalQuality?' · Оригинал':'')));if(!fileButton.querySelector('img')&&this.#callbacks.imageBlob)void this.#callbacks.imageBlob(file).then(blob=>{if(!blob||node.attachmentKey!==imageVersion||!card.isConnected)return;const url=URL.createObjectURL(blob);node.imageUrls.push(url);const img=element('img');img.alt=file.name||'Фото';img.loading='lazy';img.decoding='async';img.src=url;fileButton.prepend(img);}).catch(()=>{});}
          if(message.role==='user'&&!isImageAttachment(file)&&file.sentToModelAt&&!file.dataUrl&&this.#callbacks.resendAttachment)card.append(button('Переотправить',guard(()=>this.#callbacks.resendAttachment(file)),'filechip resend-attachment'));
          return card;
        }));
      }
      const waiting = message.status === 'streaming' && !message.content && message.phase!=='answering';
      node.waiting=waiting;if(!waiting&&!message.error){node.status.replaceChildren();node.waitFadeUntil=0;}
      const fading=performance.now()<(node.waitFadeUntil||0);
      const statusText = message.error || (waiting ? (message.progressText || (message.phase === 'compacting' ? 'Сжатие контекста…' : message.effort && !['none','off','Нет'].includes(message.effort) ? 'Думает…' : '')) : '');
      if((waiting||message.error||!fading)&&!(message.status==='error'&&message.error))node.status.textContent=statusText;
      node.status.classList.toggle('klee-wait-exit',!waiting&&!message.error&&!!message.content);
      node.status.classList.toggle('klee-working', waiting||(!message.error&&fading));
      if(message.status==='error'&&message.error&&(node.renderedError!==message.error||!node.status.querySelector('.request-error-card'))){node.status.replaceChildren(requestErrorCard(message.error,()=>this.#callbacks.regenerate(message.id)));node.renderedError=message.error;}
      node.body.classList.toggle('klee-revealing', message.status === 'streaming' && !!message.content);
      node.status.classList.toggle('hidden', !waiting&&!fading&&!message.error);
      node.actions.classList.toggle('hidden', message.status === 'streaming'||(message.status==='error'&&!message.content));
      node.root.dataset.rating = String(message.rating || 0);
      node.actions.querySelector('[data-message-action=like]')?.setAttribute('aria-pressed', String(message.rating === 1));
      for (const control of node.actions.querySelectorAll('button')) control.disabled = !!snapshot.streaming;
    }
    if(!fast){
    for (const extra of $('#chatInner').querySelectorAll('.context-working')) extra.remove();
    if (snapshot.streaming && !snapshot.messages.some(message => message.status === 'streaming')) $('#chatInner').append(element('div', 'context-working klee-working', 'Сжатие контекста…'));
    for (const divider of $('#chatInner').querySelectorAll('.context-divider')) divider.remove();
    if (snapshot.chat?.memory) {
      const memory = snapshot.chat.memory, boundary = this.#nodes.get(memory.boundaryId);
      if (boundary) {
        const divider = element('div', 'context-divider');
        divider.append(element('strong', '', 'Контекст сжат · Новое окно памяти'), element('span', 'tiny', memory.count + ' сообщений · освобождено ≈' + memory.freedTokens + ' токенов' + (memory.mode === 'local-lossy' ? ' · локальная память с потерями' : '')));
        divider.append(button('Посмотреть память модели', guard(() => this.#callbacks.memory?.()), 'btn'));
        boundary.root.after(divider);
      }
    }
    }
    if(this.#sendStreaming!==snapshot.streaming){this.#sendStreaming=snapshot.streaming;
    setComposerStreaming('chat',snapshot.streaming);
    }
    if(!fast)this.#search?.refresh(snapshot.chat?.id,snapshot.streaming);
    this.#scheduleThinking();
    if (follow) scroller.scrollTop = scroller.scrollHeight;this.#refreshDown?.();
  }
}


export function passwordVisibilityButton(input) {
  const control = button('Показать PAT', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    control.textContent = input.type === 'password' ? 'Показать PAT' : 'Скрыть PAT';
    control.setAttribute('aria-pressed', String(input.type === 'text'));
  }, 'btn');
  control.type = 'button'; control.setAttribute('aria-pressed', 'false'); return control;
}

export function renderChatTokenStrip(container, chat = {}, { limit = 1000000, weekRemaining, quotaStatus, compacted = !!chat?.memory } = {}) {
  if(!container)return;chat ||= {};
  const active=Math.max(0,Number(chat.activeContextTokens)||0),spent=Math.max(0,Number(chat.chatTokensSpent)||0),percent=spent/limit*100;
  let count=container.querySelector('#tsCount,[data-token-count]');
  if(!count){const line=element('div','ts-line');line.append(element('span','ts-title','Токены чата'));count=element('span','ts-count');count.dataset.tokenCount='';line.append(count);const bar=element('div','ts-bar'),fill=element('i');fill.dataset.tokenFill='';bar.append(fill);container.append(line,bar);}
  const percentage=Number(percent.toFixed(1)).toLocaleString('ru-RU');
  count.textContent='В этом чате: '+spent.toLocaleString('ru-RU')+' / '+limit.toLocaleString('ru-RU')+' ток. ('+percentage+'%)';
  const title=container.querySelector('.ts-title');if(title)title.textContent='ТОКЕНЫ ЧАТА:';
  container.querySelectorAll('[data-token-meta],.ts-meta').forEach(node=>node.remove());
  const fill=container.querySelector('#tsFill,[data-token-fill]');if(fill){fill.style.width=Math.min(100,percent)+'%';fill.style.background='#D97757';}
  let quota=container.querySelector('[data-free-quota]');
  if(quotaStatus&&!quotaStatus.bypass&&quotaStatus.plan!=='max'){
   if(!quota){quota=element('div','ts-free-quota');quota.dataset.freeQuota='';container.append(quota);}quota.replaceChildren();
   for(const [label,used,total] of [['Окно '+getPlan(quotaStatus.plan).windowMs/3600000+' ч',quotaStatus.usage?.windowUsed||0,getPlan(quotaStatus.plan).windowTokens],['Неделя',quotaStatus.usage?.weekUsed||0,getPlan(quotaStatus.plan).weekTokens]]){const line=element('div','ts-free-line'),left=Math.max(0,total-used),meter=element('progress');meter.max=total;meter.value=left;meter.setAttribute('aria-label',label+': осталось '+left.toLocaleString('ru-RU'));line.append(element('span','',label+' · осталось '+left.toLocaleString('ru-RU')),meter);quota.append(line);}
  }else quota?.remove();
  if(chat.tokenSpendEstimated)count.textContent+=' · часть usage недоступна';container.setAttribute('aria-label',count.textContent+'. Открыть статистику расхода');container.dataset.activeTokens=String(active);container.dataset.spentTokens=String(spent);

}
export async function confirmCodeAnalysis(plan) {
  return window.confirm('Код превышает безопасный бюджет одного запроса (25 000 токенов). Полный последовательный проход: '+plan.files+' файлов, '+plan.totalLines.toLocaleString('ru-RU')+' строк.\nЗапросы: '+plan.mapRequests+' анализа + '+plan.reduceRequests+' сжатия + 1 итоговый = '+plan.requests+'.\nОценка: ≈'+plan.estimatedInputTokens.toLocaleString('ru-RU')+' входных и до '+plan.estimatedOutputTokens.toLocaleString('ru-RU')+' выходных токенов. Каждый запрос оплачивается и учитывается отдельно. Оценка не является ценой/гарантией токенизации; ответы и сжатие могут терять детали.\nНачать? Отмена не запускает платный проход.');
}
export async function showCodeIndex(files,attachment,ui) {
  const ref=await files.index(attachment),panel=ui.createLayer('layerCodeIndex','Code Index · '+(attachment.name||'файл'));
  const info=element('p','hint',ref.codeIndex.files+' файлов · '+ref.codeIndex.totalLines.toLocaleString('ru-RU')+' строк кода · '+ref.codeIndex.totalChars.toLocaleString('ru-RU')+' символов · пропущено '+ref.codeIndex.skipped+' записей. Символы определяются эвристически; исходные чанки сохранены полностью.'),list=element('pre','code-index-list'),output=element('pre','code-range-output');
  const path=element('input','local-search'),start=element('input','local-search'),end=element('input','local-search');path.placeholder='Точный путь из индекса';start.type=end.type='number';start.min=end.min='1';start.value='1';end.value='100';path.setAttribute('aria-label','Путь файла');start.setAttribute('aria-label','С первой строки');end.setAttribute('aria-label','До строки');
  let offset=0,next;
  async function page(){const result=await files.codePage(ref,{offset,limit:100});list.textContent=result.rows.map(row=>`${row.path}:${row.line}${row.endLine?'–'+row.endLine:''} ${row.kind} ${row.name||''}`).join('\n');next=result.next;if(!path.value&&result.rows[0])path.value=result.rows[0].path;}
  panel.body.append(info,list,button('Следующая страница индекса',guard(async()=>{if(next!==null){offset=next;await page();}}),'btn'),button('К началу индекса',guard(async()=>{offset=0;await page();}),'btn'),path,start,end,button('Прочитать точные строки',guard(async()=>{const result=await files.codeLines(ref,path.value,Number(start.value),Number(end.value));output.textContent=result.text+(result.partial?'\n[Превью ограничено 200000 символов; запросите меньший диапазон. Оригинал не обрезан.]':'');}),'btn'),output);
  panel.layer.addEventListener('fed-close',()=>setTimeout(()=>panel.remove(),330),{once:true});await page();ui.openLayer('layerCodeIndex');
}
export async function confirmCodeRead({requests,round,inputChars}) {
  return window.confirm('Модель просит точные исходные строки (только чтение):\n'+requests.map(item=>item.listing?'Карта '+(item.attachmentName||'вложений')+', страница с '+item.offset:item.path+':'+item.startLine+'–'+item.endLine).join('\n')+'\nПосле чтения нужен ещё один платный API-запрос. Текущий вход ≈'+Math.ceil(inputChars/3.5).toLocaleString('ru-RU')+' токенов плюс выбранный код и ответ. Шаг '+round+' из максимум 8. Разрешить?');
}

// Shared Drawer ranking preserves the repository's message-content score.
export function rankHistoryChats(rows,query){return !query?rows:[...rows].map((chat,index)=>({chat,index,score:Number.isFinite(chat.searchScore)?chat.searchScore:fuzzyScoreItem(query,{title:chat.title,text:chat.searchSnippet||''})})).filter(r=>r.score>=.56).sort((a,b)=>b.score-a.score||a.index-b.index).map(r=>r.chat);}
