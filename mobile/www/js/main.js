import {clearFuzzySearchCaches,normalizeText} from './fuzzy-search.js';
import {startupStep,startupAsyncStep,reportStartupError,markStartup} from './startup-errors.js';
import {isAdminProfile} from './config.js';
import {composerMode,setComposerDraft} from './mode-pager.js';
import {mountChatExperience} from './chat-experience.js';
import {applyModelAura} from './personalization.js';
import {isImageAttachment} from './vision-data.js';
import {rankHistoryChats,commitHistoryList} from './ui.js';
import {renderUsageDashboard} from './usage-dashboard.js';
import {ParallelChatController} from './parallel-chat.js';
import {mountQuickActions} from './quick-actions.js';
import {readPersonalSettings} from './store.js';
import {setRuntimeChatPolicy} from './chat-policy.js';
import {normalizeDepth,depthFromEffort} from './depth.js';
import {mountDepthControl} from './depth-ui.js';
import { activeMemoryMessages, estimateContextTokens, memorySystem } from './context-memory.js';
import { saveBlob } from './download.js';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
const NativeShell = registerPlugin('FedShell');
import { initializeFirebase, waitForInitialSession, watchSession, session, requireUser, login, register, logout, resetOwnPassword, completeOwnProfile, savePreferences, syncPending, observeRecords, bindVaultToSession, watchUsage, activateAdminByCode, requireAdmin, requireAdminDisplay, watchModelsRouting, readModelsRouting } from './firebase.js';
import { getRecord, storageStatus, putRecord, listRecords, removeRecord, chatRows } from './db.js';
import { SecretVault } from './vault.js';
import { KeyEngine } from './key-engine.js';
import { normalizeModel, normalizePlan, getModel, getPlan, modelMultiplier, getEnabledModels, isModelAvailable, createDefaultModelsRouting, EFFORT_NAMES, normalizeEffort } from './config.js';
import { loadSettings, updateSettings, readSessionSnapshot, readUiSnapshot, writeUiSnapshot, loadModelsRoutingCache } from './store.js';
import { createFileService, ObjectUrlRegistry, humanSize } from './files.js';
import { ChatRepository, ChatController, decodeMessages } from './chat.js';
import { mountModelWheel, createUI, shortEffort, renderModelPicker, ChatView, $, element, button, guard, toast, hasAdminAccess, openAdminCodeDialog, renderChatTokenStrip, confirmCodeAnalysis, confirmCodeRead, showCodeIndex } from './ui.js';
import { mountSettings } from './settings-ui.js';
import { installAndroid, installPrivacyLock } from './android.js';
import { mountProjects } from './projects.js';
import { mountAdmin } from './admin.js';
import { mountStudio } from './studio.js';
import { listenVoice, stopVoice } from './voice.js';
import { mountServices } from './services.js';
import { createMeteredPool, createRoutingQuota, setRuntimeModelsRouting, clearRuntimeModelsRouting } from './llm.js';

const ui = createUI(), mediaTheme = window.matchMedia('(prefers-color-scheme: dark)');
let active = null, activeUid = '', generation = 0, entering = '', authMode = 'login';
let authBusy = false;
const EFFORTS = EFFORT_NAMES;
const effortFor = normalizeEffort;
const cachedSession = readSessionSnapshot();
const cachedUi = cachedSession && !cachedSession.disabled ? readUiSnapshot(cachedSession.uid, cachedSession.plan) : null;
let optimistic = !!cachedSession && !cachedSession.disabled, bootView, bootBanner, bootVersion = 0;
function effectivePlan(state, snapshot = session()) {
  return normalizePlan(hasAdminAccess(snapshot.profile, snapshot.user) && snapshot.profileVerified && state?.previewPlan ? state.previewPlan : snapshot.profile?.plan);
}
function selectionPlan(state, snapshot = session()) {
 const verified=snapshot.profileVerified===true;
 if(verified&&(isAdminProfile(snapshot.profile)||state?.adminBypass&&hasAdminAccess(snapshot.profile,snapshot.user)))return 'admin';
 return effectivePlan(state,snapshot);
}

function releaseBoot() {
  optimistic = false; bootVersion++; bootView?.clear(); bootView = undefined; bootBanner?.remove(); bootBanner = undefined; $('#chatScreen').inert = false;
}
function cacheUi(state, value = state.controller?.snapshot()) {
  if (state.disposed || active !== state || !value) return;
  const signature=JSON.stringify([value.chat?.temporary?null:value.chat?.id,state.preferences.model,state.preferences.theme,state.preferences.effort,effectivePlan(state)]);if(state.lastUiSignature===signature)return;state.lastUiSignature=signature;
  writeUiSnapshot(state.uid, { chatId: value.chat?.temporary ? null : value.chat?.id, model: state.preferences.model, theme: state.preferences.theme, effort: state.preferences.effort }, effectivePlan(state));
}
function setGreeting(text){const node=$('#greeting');if(node)node.textContent='С чего начнём?';}
function showBootCache() {
  if (!optimistic) return;
  $('#auth').classList.add('hidden'); $('#chatScreen').classList.remove('hidden'); $('#chatScreen').inert = false;
  $('#sideName').textContent = cachedSession.name || cachedSession.email; $('#sideMail').textContent = cachedSession.email;
  $('#sidePlan').textContent = normalizePlan(cachedSession.plan); $('#sideAdmin').classList.add('hidden');
  const model = getModel(normalizeModel(cachedUi?.model, cachedSession.plan));
  $('#modelLabel').textContent = model.name;
  setGreeting( cachedSession.name ? 'С возвращением, ' + cachedSession.name.split(' ')[0] : 'С возвращением');
  // Restore the cached screen silently; cached identity never grants server access.
  if (cachedUi?.chatId) {
    const token = ++bootVersion;
    void (async () => {
      const [chat, rows] = await Promise.all([getRecord(cachedSession.uid, 'chats', cachedUi.chatId), chatRows(cachedSession.uid, cachedUi.chatId)]);
      if (!optimistic || token !== bootVersion || !chat || chat.temporary) return;
      bootView = new ChatView(ui, {}); bootView.render({ chat, messages: decodeMessages(rows).messages, streaming: false });
    })().catch(() => { /* A missing local cache does not invalidate Auth persistence. */ });
  }
}
function saveVisibleSession(){if(typeof active!=='undefined'&&active&&!active.disposed)cacheUi(active);}
window.addEventListener('pagehide',saveVisibleSession);
document.addEventListener('visibilitychange',()=>{if(document.hidden)saveVisibleSession();});
const onNotice = event => toast(event.detail.message); window.addEventListener('fed-notice', onNotice);
function theme(value) {
  document.documentElement.dataset.theme = value === 'system' || value === 'auto' || !value ? mediaTheme.matches ? 'dark' : 'light' : value;
  if (Capacitor.isNativePlatform()) void NativeShell.appearance({ dark: document.documentElement.dataset.theme === 'dark' }).catch(error => console.warn(error.name));
  const meta=document.querySelector('meta[name=theme-color]');if(meta)meta.content = document.documentElement.dataset.theme === 'dark' ? '#17161A' : '#FAF9F5';
}
mediaTheme.addEventListener?.('change', () => theme(active?.preferences.theme)); startupStep('theme',()=>theme(cachedUi?.theme || 'system')); startupStep('boot-cache',showBootCache);
function authTab(mode) {
  authMode = mode; $('#nameField').style.display = mode === 'register' ? '' : 'none';
  $('#tabLogin').classList.toggle('on', mode === 'login'); $('#tabRegister').classList.toggle('on', mode === 'register');
  $('#authSubmit').textContent = mode === 'register' ? 'Зарегистрироваться' : 'Войти';
  $('#aPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
}
$('#tabLogin').onclick = () => authTab('login'); $('#tabRegister').onclick = () => authTab('register');
$('#adminTokenToggle').textContent = 'Вход админа (код)';
$('#adminTokenToggle').onclick = guard(() => adminCodeEntry());
$('#adminTokenBox').removeAttribute('style'); $('#adminTokenBox').classList.add('hidden');
const recovery = button('Забыли пароль?', guard(async () => { await resetOwnPassword($('#aEmail').value); toast('Запрос на восстановление отправлен'); }), 'link'); $('#authMsg').before(recovery);
const completeProfile = button('Завершить настройку профиля', guard(() => completeOwnProfile($('#aName').value)), 'btn wide hidden'); $('#authMsg').before(completeProfile);
$('#authSubmit').onclick = async () => {
  if (authBusy) return; authBusy = true; $('#authSubmit').disabled = true; $('#authMsg').textContent = '';
  try {
    if (authMode === 'register') await register($('#aEmail').value, $('#aPassword').value, $('#aName').value);
    else await login($('#aEmail').value, $('#aPassword').value);
  } catch (error) { $('#authMsg').textContent = error.message; }
  finally { authBusy = false; $('#authSubmit').disabled = false; $('#aPassword').value = ''; }
};
$('#aPassword').addEventListener('keydown', event => { if (event.key === 'Enter') $('#authSubmit').click(); });
function refreshAdminEntry(state, snapshot = session()) {
  const enabled = hasAdminAccess(snapshot.profile, snapshot.user) && !snapshot.profile?.disabled;
  $('#sideAdmin').classList.toggle('hidden',!enabled);
  const studioSwitch = document.querySelector('#modeSwitch [data-mode=studio]');
  const codeEnabled=normalizePlan(snapshot.profile?.plan)==='admin'&&snapshot.profileVerified===true&&!snapshot.profile?.disabled;document.getElementById('commandModeStudio').hidden=!codeEnabled;document.body.classList.toggle('admin-package',codeEnabled);
  studioSwitch.classList.toggle('hidden',!codeEnabled);studioSwitch.hidden=!codeEnabled;
  if(!codeEnabled){state?.studio?.close();$('#studio').classList.remove('open');document.querySelector('#modeSwitch [data-mode=chat]').classList.add('on');studioSwitch.classList.remove('on');}
  for (const node of state?.adminCodeButtons || []) node.classList.toggle('hidden', enabled);
}
async function waitForActiveAccount(uid) {
  const until = Date.now() + 10000;
  while (session().user?.uid === uid && Date.now() < until) {
    if (active?.uid === uid && active.ready && !active.disposed) return active;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Права сохранены. Дождитесь загрузки профиля и откройте админ-панель из меню.');
}
function adminCodeEntry() {
  const uid = session().user?.uid;
  if (!uid) throw new Error('Сначала войдите в аккаунт');
  ui.closeDrawer();
  return openAdminCodeDialog({ ui,
    activate: code => {
      if (session().user?.uid !== uid) throw new Error('Профиль изменился; повторите вход');
      return activateAdminByCode(code);
    },
    onActivated: async () => {
      const state = await waitForActiveAccount(uid);
      await requireAdmin(uid); if (active !== state) throw new Error('Профиль изменился');
      refreshAdminEntry(state); await models(state); await state.refreshQuota();
      ui.closeLayer('layerSettings', true); $('#sideAdmin').click();
    }
  });
}
async function openFile(state, file) {
  requireUser(state.uid); const { getFile } = await import('./db.js'); const stored = await getFile(state.uid, file.localId || file.id);
  if (active !== state) return; if (!stored) throw new Error('Файл отсутствует на этом устройстве');
  if(file.codeIndex)return showCodeIndex(state.files,file,ui);
  const panel = ui.createLayer('layerLocalFile', stored.metadata.name), url = URL.createObjectURL(stored.blob);
  if (/^image\/(jpeg|png|webp|gif)$/.test(stored.blob.type)) { const image = element('img'); image.src = url; image.alt = stored.metadata.name; image.style.width = '100%'; panel.body.append(image); }
  if (!/^image\//.test(stored.blob.type)) {
    const preview = element('pre', 'hint', 'Готовим текстовое превью…'); preview.style.whiteSpace='pre-wrap';preview.style.overflowWrap='anywhere';panel.body.append(preview);
    void state.files.resolve(file, { maxTextChars: 8000 }).then(parts => { if(active===state&&preview.isConnected)preview.textContent=parts.filter(part=>part.type==='text').map(part=>part.text).join('\n')||'Изображение для Vision'; }).catch(error=>{if(preview.isConnected)preview.textContent=error.message;});
  }
  const download = button('Сохранить файл', guard(() => saveBlob(stored.blob, stored.metadata.name)), 'btn'); panel.body.append(download);
  panel.layer.addEventListener('fed-close', () => { URL.revokeObjectURL(url); setTimeout(() => panel.remove(), 330); }, { once: true }); ui.openLayer('layerLocalFile');
}
async function localFiles(state) {
  const existing=document.getElementById('layerLocalFiles');if(existing?.classList.contains('show')){ui.openLayer(existing.id);return;}existing?.remove();
  const files=await state.files.list();requireUser(state.uid);
  const panel = ui.createLayer('layerLocalFiles', 'Файлы на устройстве');
  if(!files.length)panel.body.append(element('p','hint','На устройстве пока нет сохранённых файлов.'));
  for (const file of files) {
    const row = element('div', 'local-file-row'); row.append(button(file.name + ' · ' + humanSize(file.size), guard(() => openFile(state, file)), 'grow'),
      button('В чат', guard(async () => { let attachment = { ...file, localId: file.id, kind: /^image\/(jpeg|png|webp|gif)$/.test(file.type) ? 'image' : 'file' }; if (/\.(zip|jar|apk|epub)$/i.test(file.name)) attachment = await state.files.describe(attachment); if (!attachment) return; assertCanAttach(state,[attachment]);state.attachments.push(attachment); await chips(state); panel.remove(); ui.closeLayer('layerSettings'); }), 'mini'),
      button('Удалить', guard(async () => { if (!window.confirm('Удалить локальный файл? Ссылки в истории и локальных версиях могут перестать работать.')) return; await state.files.remove(file.id); row.remove(); state.flush(); }), 'mini')); panel.body.append(row);
  }
  panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerLocalFiles');
}
function current() { if (!active) throw new Error('Войдите в аккаунт'); requireUser(active.uid); return active; }
function autosize() { const input = $('#input'); input.style.height = 'auto'; input.style.height = Math.min(168, Math.max(40, input.scrollHeight)) + 'px'; }
$('#input').addEventListener('input', () => { autosize(); $('#cmds').classList.toggle('on', composerMode()==='chat'&&$('#swTools').classList.contains('on') && /(?:^|\s)@[^\s]*$/.test($('#input').value)); });
async function models(state) {
  const keepDrum=state.modelWheel?.isOpen();
  state.modelWheel?.refresh();
  if(keepDrum)state.modelWheel.keepDrumOpen();
  if (active !== state && state.ready) return;
  state.picker = renderModelPicker({ selected: state.preferences.model, getPlan: () => selectionPlan(state), getRouting: () => state.routing, quota: state.pool.quota,
    getEffort: () => state.preferences.effort, getDepth:()=>state.preferences.depth,
    onSelect: async model => { await state.updatePreferences({ ...state.preferences, model }); ui.closeLayer('layerModel'); },
    onEffortChange: async effort => { await state.updatePreferences({ ...state.preferences, effort, depth:depthFromEffort(effort) }); ui.setModelPane(0); },
    onSettings: () => openSettings(state), onEffort: () => ui.setModelPane(1)
  });
  state.depthControl?.setValue(state.preferences.depth);

}
async function chips(state) {
  const version = ++state.chipVersion; state.urls.clear(); const box = $('#chips'); box.replaceChildren();
  box.classList.toggle('hidden', state.attachments.length === 0);
  if(state.attachments.length)box.append(element('small','attachment-summary',state.attachments.length+' вложений · '+(state.attachments.reduce((n,f)=>n+(f.size||0),0)/1048576).toFixed(1)+' МБ'));
  for (const attachment of state.attachments) {
    const chip = element('span', 'chip');if(attachment.kind==='image')chip.classList.add('image-chip'); chip.append(element('b', '', attachment.name), element('small', '', humanSize(attachment.size) +(attachment.originalQuality?' · Оригинал':'')+ (attachment.codeIndexError ? ' · индекс не завершён: '+attachment.codeIndexError : attachment.codeIndex ? ' · '+attachment.codeIndex.files+' файлов · '+attachment.codeIndex.totalLines.toLocaleString('ru-RU')+' строк кода' : attachment.archive ? ' · ' + attachment.archive.extractedFiles + ' текстовых файлов' + (attachment.archive.truncated ? ' · частично' : '') : '')));
    if(attachment.kind!=='image'){
      chip.append(button(attachment.fullPass?'Полный прогон: вкл':'Полный прогон',()=>{if(attachment.fullPass)attachment.fullPass=false;else if(window.confirm('Полный прогон '+attachment.name+'? Может превысить 25 000 токенов и потребовать нескольких платных запросов. Для кода подробная оценка и второе подтверждение будут перед анализом. Продолжить?'))attachment.fullPass=true;void chips(state);},'mini'));
      chip.append(button(attachment.preserveWhitespace?'Пробелы сохранены':'Без сжатия пробелов',()=>{attachment.preserveWhitespace=!attachment.preserveWhitespace;void chips(state);},'mini'));
    }
    chip.append(button('×', () => { state.attachments = state.attachments.filter(item => item.localId !== attachment.localId); void chips(state); }, ''));
    box.append(chip);
    if (attachment.kind === 'image') {
      const { getFile } = await import('./db.js'); const file = await getFile(state.uid, attachment.localId);
      if (active !== state || version !== state.chipVersion) return;
      if (file) { const image = element('img'); image.alt = ''; image.loading='lazy';image.decoding='async';image.onclick=guard(()=>openFile(state,attachment)); image.src = state.urls.create(file.blob); chip.prepend(image); }
    }
  }
}
async function history(state) {
  state.historySearchAbort?.abort();const abort=new AbortController();state.historySearchAbort=abort;const query=normalizeText(state.historyQuery||'');
  const status=$('#historySearchStatus');status.hidden=!query;if(query)status.textContent='Поиск в локальной истории…';
  let rows;try{rows=query?await state.repository.search(query,{signal:abort.signal}):await state.repository.list();}catch(error){if(abort.signal.aborted)return;throw error;}
  if(active!==state||state.disposed||abort.signal.aborted)return;
  status.hidden=!query;if(query)status.textContent=rows.length?'Найдено чатов: '+rows.length:'Ничего не найдено';
  state.selectedChats ||= new Set();
  const ids=new Set(rows.map(row=>row.id));if(!query)for(const id of state.selectedChats)if(!ids.has(id))state.selectedChats.delete(id);
  $('#historySelect').textContent=state.selectingChats?'Готово':'выделить';
  $('#historySelect').setAttribute('aria-pressed',String(!!state.selectingChats));
  $('#historyDelete').hidden=!state.selectingChats;
  $('#historyDelete').disabled=!state.selectedChats.size;
  $('#historyDelete').textContent='Удалить выбранные ('+state.selectedChats.size+')';
  const visible = rankHistoryChats(rows.filter(r=>!r.archived).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||String(b.updatedAt).localeCompare(a.updatedAt)),query);
  const signature=JSON.stringify([query,!!state.selectingChats,[...state.selectedChats].sort(),visible.map(c=>[c.id,c.title,c.pinned,c.updatedAt,c.archived,c.searchSnippet])]);
  commitHistoryList($('#chatList'),state,signature,fragment=>{
  let lastGroup;
  for (const chat of visible) {
    const group = query?'РЕЗУЛЬТАТЫ':chat.pinned ? 'ЗАКРЕПЛЁННЫЕ' : new Date(chat.updatedAt).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit'});
    if (group !== lastGroup) { fragment.append(element('div', chat.pinned?'section-label pinned-heading':'section-label', group)); lastGroup = group; }
    const row = element('div', 'chatrow');row.dataset.chatId=chat.id;if(state.controller.activeStreams?.[chat.id])row.classList.add('is-working');
    const toggle=()=>{if(state.selectedChats.has(chat.id))state.selectedChats.delete(chat.id);else state.selectedChats.add(chat.id);void history(state);};
    if(state.selectingChats){const check=element('input','chat-select');check.type='checkbox';check.checked=state.selectedChats.has(chat.id);check.setAttribute('aria-label','Выбрать '+chat.title);check.onchange=toggle;row.append(check);}
    let touchStart;row.addEventListener('pointerdown',e=>{touchStart={x:e.clientX,y:e.clientY};},{passive:true});row.addEventListener('pointerup',e=>{if(touchStart&&touchStart.x-e.clientX>60&&Math.abs(touchStart.y-e.clientY)<30){chatActions(state,chat);touchStart=null;}},{passive:true});
    row.append(button(chat.title,guard(async()=>{if(state.selectingChats){toggle();return;}await state.controller.open(chat.id);ui.closeDrawer();}),'t'));
    if(query&&chat.searchSnippet)row.querySelector('.t')?.append(element('small','history-snippet',chat.searchSnippet));
    if(!state.selectingChats)row.append(button('⋯',guard(()=>chatActions(state,chat)),'more'));fragment.append(row);
  }
  },container=>{for(const row of container.querySelectorAll('.chatrow[data-chat-id]')){row.classList.toggle('is-working',!!state.controller.activeStreams?.[row.dataset.chatId]);row.classList.toggle('is-active',row.dataset.chatId===state.controller.snapshot().chat?.id);}});
}
function chatActions(state, chat) {
  const sheet = ui.createLayer('layerChatActions', 'Действия с чатом');
  const field = element('input', 'local-search'); field.value = chat.title; field.maxLength = 100; sheet.body.append(field);
  sheet.body.append(button('Переименовать', guard(async () => { await state.repository.saveChat({ ...chat, title: field.value.trim() || 'Чат', updatedAt: new Date().toISOString() }); sheet.remove(); await history(state); state.flush(); })),
    button(chat.pinned ? 'Открепить' : 'Закрепить', guard(async () => { await state.repository.saveChat({ ...chat, pinned: !chat.pinned }); sheet.remove(); await history(state); state.flush(); })),
    button('Удалить чат и сообщения', guard(async () => { if(state.controller.activeStreams?.[chat.id])throw new Error('Сначала остановите ответ в этом чате');if (!window.confirm('Удалить чат и все его сообщения?')) return; await state.repository.remove(chat.id); if (state.controller.snapshot().chat?.id === chat.id) await state.controller.newChat(); sheet.remove(); await history(state); state.flush(); })));
  sheet.layer.addEventListener('fed-close', () => setTimeout(() => sheet.remove(), 330), { once: true }); ui.openLayer('layerChatActions');
}
function assertCanAttach(state,files){
 if(['none','basic','free'].includes(session().profile?.plan||'basic')&&[...state.attachments,...files].filter(isImageAttachment).length>3)throw new Error('Free: можно прикрепить не более 3 фото за запрос');
}
async function importFiles(input) {
  const state = current();
  if (state.importController) throw new Error('Дождитесь текущего импорта');
  state.importController = new AbortController(); const signal = state.importController.signal;
  $('#uplCard').classList.remove('hidden'); $('#uplBar').style.width = '100%'; $('#uplBar').classList.add('import-pulse'); $('#uplSub').textContent = 'Распаковка и сохранение на устройстве…'; $('#uplSub').classList.add('klee-working');
  $('#uplCancel').onclick = () => { state.importController?.abort(); $('#uplSub').textContent = 'Отмена…'; };
  try {
    const selectedFiles=Array.from(input.files||[]);assertCanAttach(state,selectedFiles);
    for (const file of selectedFiles) {
      $('#uplName').textContent = file.name;
      let attachment = await state.files.import(file, { projectId: state.projects.selected?.id || null, signal, onProgress:progress=>{if(active===state)$('#uplSub').textContent='Code Index: '+(progress.lines||0).toLocaleString('ru-RU')+' строк';} });
      if (active !== state || signal.aborted) return; if (attachment) {assertCanAttach(state,[attachment]);state.attachments.push(attachment);}
    }
    await chips(state); state.flush();
  } finally { input.value = ''; state.importController = null; if (active === state) { $('#uplCard').classList.add('hidden'); $('#uplBar').classList.remove('import-pulse'); $('#uplSub').classList.remove('klee-working'); } }
}

for (const [tile, input] of [['tileCamera', 'fileCamera'], ['tilePhoto', 'filePhoto'], ['tileFiles', 'fileDocs']]) {
  $('#' + tile).onclick = () => { ui.closeLayer('layerAttach'); $('#' + input).click(); };
  $('#' + input).addEventListener('change', guard(() => importFiles($('#' + input))));
}
const quickActions=startupStep('quick-actions',()=>mountQuickActions({haptics:()=>!active||readPersonalSettings(active.uid).haptics!==false,openMenu:()=>{if(composerMode()==='chat'){if($('#layerAttach').classList.contains('open'))ui.closeLayer('layerAttach',true);else ui.openLayer('layerAttach');}}}),()=>{const plus=$('#btnPlus');if(plus)plus.onclick=()=>ui.openLayer('layerAttach');});
window.addEventListener('klee-mode-error',e=>toast(e.detail));
$('#btnModel').onclick = guard(async () => { const state = current(); await models(state); ui.openLayer('layerModel'); requestAnimationFrame(() => ui.setModelPane(0)); });
$('#drawerModelSettings').onclick=$('#btnModel').onclick;
$('#sideNew').onclick = guard(async () => { const state = current();state.studio?.close(); await state.controller.newChat(); ui.closeDrawer(); });
$('#btnGhost').onclick = guard(async () => { const state = current();state.studio?.close();await state.controller.newChat({ temporary: false }); });
let historySearchTimer;
$('#historySearch').addEventListener('input',()=>{clearTimeout(historySearchTimer);const state=active;if(!state||state.disposed)return;state.historyQuery=$('#historySearch').value;state.historySearchAbort?.abort();historySearchTimer=setTimeout(()=>{if(active===state&&!state.disposed)void history(state).catch(error=>{if(error.name!=='AbortError')toast('Не удалось выполнить поиск');});},160);});
$('#historySelect').onclick=guard(async()=>{const state=current();state.selectingChats=!state.selectingChats;if(!state.selectingChats)state.selectedChats?.clear();await history(state);});
$('#historyDelete').onclick=guard(async()=>{const state=current(),ids=[...(state.selectedChats||[])];if(ids.includes(state.controller.snapshot().chat?.id)&&(state.controller.snapshot().streaming||state.sending))throw new Error('Сначала остановите ответ и дождитесь сохранения активного чата.');if(ids.some(id=>state.controller.activeStreams?.[id]))throw new Error('Сначала остановите выбранные фоновые чаты');if(!ids.length||!window.confirm('Удалить выбранные чаты ('+ids.length+') и все их сообщения?'))return;$('#historyDelete').disabled=true;try{const currentId=state.controller.snapshot().chat?.id;if(ids.includes(currentId))state.controller.stop();for(const id of ids){requireUser(state.uid);await state.repository.remove(id);state.selectedChats.delete(id);}if(ids.includes(currentId))await state.controller.newChat();state.flush();}finally{await history(state);}});
$('#sideSettings').onclick=guard(()=>{const state=current();ui.closeDrawer();openSettings(state);});
$('#rowConnectors').onclick = () => ui.openLayer('layerConnectors');
for(const [id,mode]of [['commandModeChat','chat'],['commandModeStudio','studio']])$('#'+id).onclick=()=>{const tab=document.querySelector('#modeSwitch [data-mode='+mode+']');if(tab&&!tab.hidden){ui.closeLayer('layerConnectors',true);ui.closeDrawer();tab.click();}};
$('#rowTools').onclick = () => { $('#swTools').classList.toggle('on'); $('#cmds').classList.remove('on'); };
for (const node of document.querySelectorAll('[data-chat-mode]')) node.onclick = guard(async () => { const state = current(); await state.updatePreferences({ ...state.preferences, mode: node.dataset.chatMode }); document.querySelectorAll('[data-chat-mode]').forEach(row => row.querySelector('.mode-check').textContent = row === node ? '✓' : ''); ui.closeLayer('layerConnectors'); });
for (const node of document.querySelectorAll('[data-cmd]')) node.onclick = () => { $('#input').value = $('#input').value.replace(/(?:^|\s)@[^\s]*$/, '').trim() + ' ' + node.dataset.cmd + ' '; $('#cmds').classList.remove('on'); autosize(); };
$('#input').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); $('#btnSend').click(); } });
$('#btnVoice').onclick = guard(async () => {if(composerMode()!=='chat')return; const state=current();if(state.sending||state.controller.snapshot().streaming){toast('Сначала завершите текущий ответ');return;}const result=await listenVoice({transcribe:(blob,{signal})=>state.pool.transcribe(blob,{model:state.preferences.model,signal})});if(active===state&&result?.text){$('#input').value+=($('#input').value?' ':'')+result.text;autosize();if(result.send)$('#btnSend').click();else $('#input').focus();} });
$('#btnSend').onclick = guard(async () => {
  if(composerMode()==='studio')return current().studio.send();
  const state = current(); if (state.controller.snapshot().streaming) { state.controller.stop(); return; }
  if (state.sending) { state.prepareAbort?.abort(); state.pool.abort(); state.services?.abort(); toast('Запрос остановлен'); return; }
  const text = $('#input').value, attachments = structuredClone(state.attachments);
  if (!text.trim() && !attachments.length) return;
  if(navigator.onLine!==false)await state.pool.quota.check(state.preferences.model);
  state.sending = true; state.prepareAbort = new AbortController();const preparation=state.prepareAbort;
  $('#btnSend').setAttribute('aria-label', 'Остановить'); $('#btnSend').classList.add('generating');
  try {
    if (navigator.onLine!==false&&!(await state.pool.list()).some(entry => entry.enabled)) { toast('Общий шлюз не настроен. Обратитесь к администратору'); await openSettings(state); return; }
    if (state.prepareAbort.signal.aborted || active !== state) throw new DOMException('Запрос остановлен', 'AbortError');
    let prompt = text;
    let oneShotModel=state.preferences.model;
    const mention=prompt.match(/^@(opus|sonnet|gpt|gemini)\b\s*/i);if(mention){const model=getEnabledModels(state.routing).find(m=>(m.id+' '+m.name).toLowerCase().includes(mention[1].toLowerCase())&&isModelAvailable(m.id,selectionPlan(state),state.routing));if(!model)throw new Error('Модель @'+mention[1]+' недоступна в текущем тарифе');oneShotModel=model.id;prompt=prompt.slice(mention[0].length);}
    if (prompt.startsWith('@кратко')) prompt = 'Ответь кратко.\n' + prompt.slice(7);
    if (prompt.startsWith('@пошагово')) prompt = 'Объясни по шагам.\n' + prompt.slice(9);
    if (prompt.startsWith('@код')) prompt = 'Напиши полный рабочий код.\n' + prompt.slice(4);
    const context = await (state.projects?.context() || '');
    const searchConfig=(await loadSettings(state.uid)).services;
    if (state.prepareAbort.signal.aborted) throw new DOMException('Запрос остановлен', 'AbortError');
    const operation = state.controller.send({ text: prompt, attachments, ...state.preferences,model:oneShotModel,modelId:oneShotModel, instructions: context, searchConfig, forceSearch:state.services?.search });
    state.sending=false;state.prepareAbort=null;state.services?.clearSearch();setComposerDraft('chat','',text); state.attachments = []; void chips(state); autosize();
    try { await operation;if(readPersonalSettings(state.uid).notifications&&globalThis.Notification?.permission==='granted')new Notification('klee',{body:'Ответ готов'}); } catch (error) { if (active === state) { setComposerDraft('chat',text,''); state.attachments = attachments; await chips(state); autosize(); } throw error; } await history(state); state.flush();
  } finally { if(state.prepareAbort===preparation){state.sending = false; state.prepareAbort = null;} if (active === state) state.view.render(state.controller.snapshot()); }
});
function editResponse(state, id) {
  const messages = state.controller.snapshot().messages, index = messages.findIndex(message => message.id === id);
  const original = messages[index - 1];
  if (index < 1 || original?.role !== 'user') throw new Error('Исходный запрос не найден');
  document.getElementById('layerEditResponse')?.remove();
  const panel = ui.createLayer('layerEditResponse', 'Изменить запрос и ответ'), form = element('form');
  const label = element('label', 'form-field', 'Запрос'), input = element('textarea', 'local-search');
  input.value = original.content; input.rows = 7; input.maxLength = 100000; input.required = true; input.name = 'editedPrompt'; label.append(input);
  const save = element('button', 'btn primary', 'Сохранить и перегенерировать'); save.type = 'submit';
  const cancel = button('Отмена', () => panel.remove(), 'btn');
  const hint = element('p', 'hint', 'Ответ и последующие сообщения будут заменены. Новый запрос расходует токены.');
  const status = element('p', 'hint'); status.setAttribute('role', 'status');
  let busy = false;
  form.onsubmit = event => {
    event.preventDefault(); if (busy || active !== state) return;
    busy = true; save.disabled = true; cancel.disabled = true; status.textContent = 'Генерация нового ответа…';
    void (async () => {
      await state.controller.editAndRegenerate(id, input.value, { ...state.preferences, instructions: await (state.projects?.context() || '') });
      if (active === state) { panel.remove(); state.flush(); await history(state); }
    })().catch(error => { status.textContent = error.message; }).finally(() => { busy = false; save.disabled = false; cancel.disabled = false; });
  };
  form.append(label, hint, save, cancel, status); panel.body.append(form);
  panel.layer.addEventListener('fed-close', () => { input.value = ''; setTimeout(() => panel.remove(), 330); }, { once: true });
  ui.openLayer('layerEditResponse'); input.focus();
}
async function enter(snapshot, version) {
  const uid = snapshot.user.uid;
  const previousPreferences = await getRecord(uid, 'settings', 'preferences');
  const deviceSettings = await loadSettings(uid);
  const routing = await loadModelsRoutingCache(uid) || createDefaultModelsRouting();
  const preferences = { theme: deviceSettings.theme, effort: 'medium', mode: 'default', ...previousPreferences, model: normalizeModel(previousPreferences?.model ?? deviceSettings.model, snapshot.profile.plan, routing) };
  preferences.depth = normalizeDepth(deviceSettings.depth ?? previousPreferences?.depth);
  preferences.effort = effortFor(deviceSettings.effort !== 'medium' ? deviceSettings.effort : preferences.effort);
  if (previousPreferences && previousPreferences.model !== preferences.model) await savePreferences(uid, preferences);
  await updateSettings(uid, { model: preferences.model, theme: preferences.theme, effort: preferences.effort, depth:preferences.depth });
  if (version !== generation) return;
  const state = { uid, preferences, attachments: [], chipVersion: 0, urls: new ObjectUrlRegistry(), ready: false, disposed: false, routing };
  setRuntimeModelsRouting(uid, routing);
  state.vault = new SecretVault(uid);
  const engine = new KeyEngine(uid, { assertOwner: requireUser });
  engine.quota = createRoutingQuota(engine.quota, () => state.routing);
  state.pool = createMeteredPool(engine, {
    getEffort: () => preferences.effort, getImageSettings:()=>({allowUncompressed:readPersonalSettings(uid).allowUncompressedPhotos===true}), beforeRequest: () => state.recoverCharges(),
    persistCharge: value => putRecord(uid, 'settings', 'charge_' + value.ticket.id, value, { cloud: false }),
    completeCharge: ticketId => removeRecord(uid, 'settings', 'charge_' + ticketId, { cloud: false }),
    onAccounting: () => { if (active === state) void state.refreshQuota(); }, notify: message => { if (active === state) toast(message); }
  });
  let recovering;
  state.recoverCharges = () => {
    if (recovering) return recovering;
    recovering = (async () => {
      const rows = await listRecords(uid, 'settings', { limit: 1000 });
      for (const row of rows.filter(row => row.id.startsWith('charge_') && row.ticket)) {
        requireUser(uid); await state.pool.quota.record({...row.ticket,legacyBillingVersion:row.billingVersion||1}, row.totalTokens, row.usage,row.userCharge);
        await removeRecord(uid, 'settings', row.id, { cloud: false });
      }
    })().finally(() => { recovering = undefined; }); return recovering;
  };
  state.refreshQuota = async () => {
    try {
      const status = await state.pool.quota.status(); if (active !== state) return;
      state.weekRemaining=status.weekRemaining;state.quotaStatus=status;
      const model=getModel(state.preferences.model,state.routing);
      renderChatTokenStrip($('#tokenStrip'),state.controller?.snapshot().chat,{limit:model?.contextWindow||model?.context||1000000,weekRemaining:state.weekRemaining,quotaStatus:state.quotaStatus});
    } catch { if (active === state) renderChatTokenStrip($('#tokenStrip'),state.controller?.snapshot().chat,{limit:1000000,weekRemaining:state.weekRemaining,quotaStatus:state.quotaStatus}); }
  };
  state.files = createFileService(uid); state.repository = new ChatRepository(uid, { authorize: requireUser });
  state.updatePreferences = async next => { requireUser(uid); next = { ...next, model: normalizeModel(next.model, selectionPlan(state), state.routing), effort: effortFor(next.effort), depth:normalizeDepth(next.depth), theme: ['system', 'auto', 'light', 'dark'].includes(next.theme) ? next.theme : 'system' }; await updateSettings(uid, { model: next.model, theme: next.theme, effort: next.effort, depth:next.depth }); await savePreferences(uid, next); if (version !== generation) return; Object.assign(preferences, next); theme(preferences.theme); applyModelAura(preferences.model);cacheUi(state); await models(state); state.flush(); };
  state.controller = new ParallelChatController({onCompleted:snapshot=>{if(readPersonalSettings(uid).notifications&&document.hidden){try{window.KleeBackgroundBridge?.completed(snapshot.chat.id,snapshot.chat.title,snapshot.messages.at(-1)?.content?.slice(0,200)||'Ответ готов');}catch{}}},canNavigate:()=>!state.sending,getPlan:()=>session().profile?.plan==='admin'&&session().profileVerified!==true?'pro':session().profile?.plan, repository: state.repository, pool: state.pool, files: state.files, authorize: requireUser, confirmAnalysis:confirmCodeAnalysis, confirmCodeRead, notify: message => { if (version === generation) toast(message); }, onChange: value => {
    if (version !== generation) return;
    if (optimistic) releaseBoot();
    state.view.render(value);state.experience?.update(value);
    const paintUsage=!value.streaming||!state.lastUsagePaint||performance.now()-state.lastUsagePaint>=250;
    if(paintUsage){state.lastUsagePaint=performance.now();const model=getModel(state.preferences.model,state.routing);
    renderChatTokenStrip($('#tokenStrip'),value.chat,{limit:model?.contextWindow||model?.context||1000000,weekRemaining:state.weekRemaining,quotaStatus:state.quotaStatus});
    cacheUi(state, value);}
    $('#btnGhost').classList.remove('on');
    if (state.watchedChat !== value.chat?.id || (!state.stopMessages && value.messages.length > 0)) {
      state.stopMessages?.(); state.watchedChat = value.chat?.id;
      if (value.chat && value.messages.length > 0 && !value.chat.temporary) state.stopMessages = observeRecords(uid, 'messages', () => { if (version === generation && !state.controller.snapshot().streaming) void state.controller.refresh().catch(error => toast(error.message)); }, { chatId: value.chat.id, max: 500, onError: error => { if (version === generation) console.warn('Messages sync:', error.code); } });
    }
  } });
  state.view = new ChatView(ui, {
    widgetOwner:uid,reviewQuiz:async(text,chatId)=>{if(active!==state||state.controller.snapshot().chat?.id!==chatId)throw new Error('Откройте исходный чат теста');if(state.sending||state.controller.snapshot().streaming)throw new Error('Дождитесь завершения ответа');state.sending=true;try{await state.controller.reviewQuiz(text,{...state.preferences,instructions:await (state.projects?.context() || '')});await history(state);state.flush();}finally{state.sending=false;}},
    imageBlob:async file=>{const {getFile}=await import('./db.js');return (await getFile(uid,file.localId||file.id))?.blob;},
    deleteMessage:id=>state.controller.deleteMessage(id),
    modelRegenerate:async id=>{const sheet=ui.createLayer('layerRegenerateModels','Повторить другой моделью');for(const family of ['opus','sonnet','gpt','gemini']){const model=getEnabledModels(state.routing).find(m=>(m.id+' '+m.name).toLowerCase().includes(family)&&isModelAvailable(m.id,selectionPlan(state),state.routing));if(model)sheet.body.append(button(model.name,guard(async()=>{sheet.remove();await state.controller.regenerate(id,{...state.preferences,model:model.id,modelId:model.id});}),'btn'));}ui.openLayer('layerRegenerateModels');},
    continueAnswer:id=>state.controller.continueAnswer(id,state.preferences),
    branch:async id=>{const chatId=await state.controller.branch(id);await state.controller.open(chatId);await history(state);},
 memory: () => showMemory(state), attachment: file => openFile(state, file), resendAttachment: async file => {assertCanAttach(state,[file]); if(state.attachments.length>=16)throw new Error('За раз до 16 файлов');state.attachments.push({...file,referenceOnly:false,forceResend:true,fullPass:false});await chips(state);$('#input').focus();toast('Файл добавлен к следующему сообщению'); }, edit: id => editResponse(state, id), rate: (id, rating) => state.controller.rate(id, rating), regenerate: async id => { await state.controller.regenerate(id, { ...preferences, instructions: await (state.projects?.context() || '') }); state.flush(); } });
  state.flush = () => {
    if (version !== generation || navigator.onLine === false || state.flushing) return;
    state.flushing = true;
    void state.recoverCharges().then(() => state.pool.quota.flush()).then(() => state.refreshQuota()).catch(error => console.warn('Quota sync:', error.name));
    void syncPending(uid).then(result => { if (result.remaining && version === generation) state.flushTimer = setTimeout(state.flush, 1000); }).catch(error => { if (version === generation) console.warn('Sync pending:', error.code || error.name); }).finally(() => { state.flushing = false; });
  };
  state.settings = startupStep('settings-ui',()=>mountSettings({ ui, uid, vault: state.vault, engine: state.pool, preferences, onPreferences: state.updatePreferences, onModelsChanged: () => models(state), onGitHubConnected: config => state.studio?.connectRemote(config), onGitHubDisconnected: () => state.studio?.disconnectRemote() }));
  state.experience=startupStep('chat-experience',()=>mountChatExperience({uid,getModel:()=>state.preferences.model,getSnapshot:()=>state.controller.snapshot(),onCommands:()=>{void openSettings(state).then(()=>window.dispatchEvent(new CustomEvent('klee-settings-page',{detail:'commands'}))).catch(e=>toast(e.message));},onError:error=>toast(error.message)}));
  state.projects = startupStep('projects',()=>mountProjects({ ui, uid, files: state.files, authorize: requireUser, onChange: state.flush }));
  state.services = startupStep('services',()=>mountServices({ ui, uid, vault: state.vault, pool: state.pool, files: state.files, preferences, authorize: requireUser }));
  state.admin = startupStep('admin',()=>mountAdmin({ ui, uid, vault:state.vault, authorize: requireUser, openSettings: () => openSettings(state), quota: state.pool.quota,
    getAdminOptions: () => ({ bypass: !!state.adminBypass, previewPlan: state.previewPlan || '' }),
    onAdminOptions: async options => {
      if (state.pool.meteringBusy) throw new Error('Дождитесь завершения запроса');
      await state.pool.quota.setAdminOptions(options);
      if (!state.previewPlan && options.previewPlan) state.originalModel = preferences.model;
      state.adminBypass = !!options.bypass; state.previewPlan = options.previewPlan || undefined;
      preferences.model = normalizeModel(!options.previewPlan && state.originalModel ? state.originalModel : preferences.model, selectionPlan(state), state.routing);
      if (!options.previewPlan) state.originalModel = undefined;
      await models(state); await state.refreshQuota();
    }, isMeteringBusy: () => state.pool.meteringBusy }));
  state.studio = startupStep('studio',()=>mountStudio({ ui, uid, pool: state.pool, files: state.files, preferences, authorize: requireUser, projects: state.projects, vault: state.vault, openSettings: () => openSettings(state) }));
  state.unbindVault = bindVaultToSession(state.vault); state.stopPrivacy = await startupAsyncStep('privacy-lock',()=>installPrivacyLock(state.vault,()=>state.controller.activeCount>0));
  if (version !== generation) { disposeState(state); return; }
  active = state; state.ready = true;setTimeout(()=>void openNotificationTarget(),700);setRuntimeChatPolicy(deviceSettings.chatPolicy);
  const {doc:policyDoc,onSnapshot:watchPolicy}=await import('firebase/firestore');
  state.stopPolicy=watchPolicy(policyDoc(initializeFirebase().db,'systemConfig','chat_policy'),snap=>{if(active!==state)return;try{setRuntimeChatPolicy(snap.exists()?snap.data():null);void updateSettings(uid,{chatPolicy:snap.exists()?snap.data():null}).catch(()=>{});}catch(error){toast(error.message);}},()=>{if(active===state)setRuntimeChatPolicy(null);});
  const applyRouting = async value => {
    if (!value || state.disposed || active !== state || value.updatedAt < state.routing.updatedAt) return;
    state.routing = value; setRuntimeModelsRouting(uid, value);
    const next = normalizeModel(preferences.model, selectionPlan(state), value);
    if (next !== preferences.model) {
      preferences.model = next;
      await savePreferences(uid, preferences);
      if (state.disposed || active !== state) return;
    }
    await models(state);
  };
  state.stopModels = watchModelsRouting(uid, (value, error) => { if (!error) void applyRouting(value).catch(error => toast(error.message)); });
  void readModelsRouting(uid, { server: true }).then(applyRouting).catch(() => {});
  void (async () => {
    const { getDocs, collection, query, limit } = await import('firebase/firestore');
    const seen = await getRecord(uid, 'settings', 'noticeDismissed') || {};
    const rows = await getDocs(query(collection(initializeFirebase().db, 'announcements'), limit(20)));
    if (active !== state) return;
    const notices = rows.docs.filter(row => row.data().enabled !== false && !seen[row.id]);
    if (!notices.length) return;
    const box = element('section', 'notice'); state.announcement = box;
    for (const row of notices) { const line = element('div'); line.append(element('p', '', String(row.data().text || row.data().message || row.data().title || '').slice(0,2000)), button('Скрыть', guard(async () => { seen[row.id] = true; await putRecord(uid, 'settings', 'noticeDismissed', seen, { cloud:false }); line.remove(); }), 'mini')); box.append(line); }
    $('#chatInner').prepend(box);
  })().catch(error => console.warn('Announcements:', error.code));


  const inventory = button('Файлы на устройстве', guard(() => localFiles(state)), 'row'); inventory.dataset.filesSettings='';inventory.hidden=true;$('#layerSettings .sheet-body')?.append(inventory); state.inventoryButton = inventory;
  state.modelWheel=startupStep('model-wheel',()=>mountModelWheel({getAccessState:()=>selectionPlan(state),getModels:()=>getEnabledModels(state.routing).map(model=>({...model,locked:!isModelAvailable(model.id,selectionPlan(state),state.routing),multiplier:modelMultiplier(model.id,selectionPlan(state),state.routing)})),getSelected:()=>state.preferences.model,haptics:()=>readPersonalSettings(uid).haptics!==false,onSelect:async model=>{requireUser(uid);if(active!==state||!isModelAvailable(model,selectionPlan(state),state.routing))throw new Error('Модель больше недоступна');await updateSettings(uid,{model});await savePreferences(uid,{...state.preferences,model:state.preferences.model});toast('Модель: '+(getModel(model)?.name||model));},onPreview:model=>{requireUser(uid);if(active!==state||!isModelAvailable(model,selectionPlan(state),state.routing))throw new Error('Модель больше недоступна');state.preferences.model=model;applyModelAura(model);cacheUi(state);state.flush();},onError:error=>toast(error.message)}));
  state.depthControl=startupStep('depth-control',()=>mountDepthControl({value:preferences.depth,onChange:depth=>state.updatePreferences({...preferences,depth}),onError:error=>toast(error.message)}));
  const sideAdmin=$('#sideAdmin'),openPanel=sideAdmin.onclick;
  sideAdmin.onclick=guard(async event=>{if(!hasAdminAccess(session().profile,session().user))return adminCodeEntry();await requireAdminDisplay(uid);if(active!==state)throw new Error('Профиль изменился');ui.closeDrawer();await openPanel(event);});
  sideAdmin.textContent='Admin';sideAdmin.setAttribute('aria-label','Админ-панель');
  state.adminCodeButtons=[];refreshAdminEntry(state);
  const logoutButton=button('Выйти из аккаунта',guard(async()=>{state.controller.stop();await logout();}),'row');logoutButton.hidden=true;$('#layerSettings .sheet-body')?.append(logoutButton);
  state.stopChats = observeRecords(uid, 'chats', () => { if (version === generation) void history(state); }, { max: 500, onError: error => console.warn('Chats sync:', error.code) });
  state.stopProjects = observeRecords(uid, 'projects', () => { if (active === state) void state.projects?.refresh(); }, { max: 500, onError: error => console.warn('Projects sync:', error.code) });
  state.interval = setInterval(state.flush, 30000);
  $('#auth').classList.add('hidden'); $('#chatScreen').classList.remove('hidden'); theme(preferences.theme);
  const savedUi = readUiSnapshot(uid, snapshot.profile.plan);
  if (savedUi?.chatId && await state.repository.get(savedUi.chatId)) await state.controller.open(savedUi.chatId);
  else await state.controller.newChat();
  state.stopUsage = watchUsage(uid, () => { if (active === state) void state.refreshQuota(); });
  void state.recoverCharges().then(() => state.pool.quota.flush()).then(() => state.refreshQuota()).catch(() => toast('Не удалось восстановить учёт предыдущего запроса'));
  await models(state); await history(state); await state.projects?.refresh(); state.flush(); autosize();markStartup('account-ready');
}
function disposeState(state) {
  clearTimeout(historySearchTimer);state.historySearchAbort?.abort();clearFuzzySearchCaches();$('#historySearch').value='';$('#historySearchStatus').hidden=true;state.disposed = true; state.experience?.dispose();state.modelWheel?.dispose(); state.stopPolicy?.();setRuntimeChatPolicy(null);state.depthControl?.dispose(); state.picker?.dispose(); clearRuntimeModelsRouting(state.uid); state.importController?.abort(); state.prepareAbort?.abort(); void stopVoice().catch(error => console.warn(error.name)); state.controller.dispose(); state.pool.dispose(); state.unbindVault?.(); state.vault.lock();
  state.stopUsage?.(); state.stopChats?.(); state.stopMessages?.(); state.stopProjects?.(); state.stopModels?.(); state.stopPrivacy?.(); state.urls.clear();
  state.settings?.dispose(); state.projects?.dispose(); state.services?.dispose(); state.admin?.dispose(); state.studio?.dispose();
  for (const node of state.adminCodeButtons || []) node.remove();
  state.keyButton?.remove(); state.search?.remove(); state.inventoryButton?.remove(); state.announcement?.remove(); clearInterval(state.interval); clearTimeout(state.flushTimer); state.view.clear();
}
// Clear UID-owned rows, never the structural #chatInner/#welcome subtree.
function clearChatForAccountChange(){
 const inner=$('#chatInner'),welcome=$('#welcome');
 if(!inner)throw new Error('Отсутствует каркас чата: #chatInner');
 for(const node of [...inner.children])if(node!==welcome)node.remove();
 if(welcome)welcome.classList.remove('hidden');
 $('#chatScreen').inert=false;
}
function updateSession(snapshot) {
  const uid = snapshot.user?.uid || '';
  if (optimistic && !snapshot.profile?.disabled && (!uid || uid === cachedSession.uid) &&
    (!snapshot.ready || snapshot.restoring || (uid && !snapshot.profile && !snapshot.profileVerified))) return;
  if (optimistic && ((!uid && snapshot.ready && !snapshot.restoring) || (uid && uid !== cachedSession.uid) || snapshot.profile?.disabled || (snapshot.profileVerified && !snapshot.profile))) releaseBoot();
  if (uid !== activeUid || snapshot.profile?.disabled) {
    generation++; entering = ''; activeUid = uid;
    const previous = active; active = null; if (previous) disposeState(previous);
    ui.closeAll(); clearChatForAccountChange(); $('#input').value = ''; $('#chips').replaceChildren(); $('#chatList').replaceChildren(); $('#projectList').replaceChildren();
    $('#studio').classList.remove('open'); $('#admin').classList.remove('open'); $('#uplCard').classList.add('hidden');
  }
  if (!snapshot.user || !snapshot.profile || snapshot.profile.disabled) {
    $('#chatScreen').classList.add('hidden'); $('#auth').classList.remove('hidden'); $('#sideAdmin').classList.add('hidden');
    $('#authMsg').textContent = snapshot.error || (!snapshot.ready ? 'Восстанавливаем сеанс…' : snapshot.user ? 'Проверяем профиль. Без сети доступен только ранее сохранённый сеанс.' : '');
    completeProfile.classList.toggle('hidden', !(snapshot.user && !snapshot.profile && snapshot.profileVerified));
    return;
  }
  if (!hasAdminAccess(snapshot.profile, snapshot.user)) { $('#admin').classList.remove('open'); $('#paneAdmin').replaceChildren(); $('#paneUsers').replaceChildren(); for (const layer of document.querySelectorAll('[id^=layerAdmin]:not(#layerAdminCode), #layerUserEditor, #layerPayments, #layerAudit, #layerCreateUser')) { ui.closeLayer(layer.id, true); layer.remove(); } }
  const hour = new Date().getHours(), firstName = String(snapshot.profile.name || '').split(' ')[0]; setGreeting( (hour >= 5 && hour < 12 ? 'Доброе утро' : hour >= 12 && hour < 18 ? 'Добрый день' : hour >= 18 && hour < 23 ? 'Добрый вечер' : 'Доброй ночи') + (firstName ? ', ' + firstName : ''));
  $('#sideName').textContent = snapshot.profile.name || snapshot.user.email; $('#sideMail').textContent = snapshot.user.email;
  if(/^data:image\/jpeg;base64,/.test(snapshot.profile.photoURL||'')){const image=element('img');image.src=snapshot.profile.photoURL;image.alt='Аватар';image.style.cssText='width:100%;height:100%;object-fit:cover;border-radius:50%';$('#sideAvatar').replaceChildren(image);}else $('#sideAvatar').textContent=(snapshot.profile.name||snapshot.user.email||'F').slice(0,2).toUpperCase();
  $('#sidePlan').textContent = normalizePlan(snapshot.profile.plan); refreshAdminEntry(active, snapshot);
  $('#promoRow').classList.toggle('hidden', snapshot.profile.plan !== 'basic'||hasAdminAccess(snapshot.profile,snapshot.user)||active?.adminBypass===true);
  const configuredFileLimit = snapshot.profile.fileLimitBytes;
  const displayFileLimit = Number.isSafeInteger(configuredFileLimit) && configuredFileLimit !== 26214400 ? Math.max(0, Math.min(1073741824, configuredFileLimit)) : 1073741824;
  $('#tileFilesSub').textContent = 'до ' + humanSize(displayFileLimit);
  $('#hintFiles').textContent = 'Исходные файлы до 1 ГБ. Архивы читаются частями; текстовый контекст до 200 000 символов. Бинарные файлы не загружаются модели.';
  if (active) {
    if (active.ready) { $('#auth').classList.add('hidden'); $('#chatScreen').classList.remove('hidden'); }
    if (!hasAdminAccess(snapshot.profile, snapshot.user)) { active.previewPlan = undefined; active.adminBypass = false; }
    const model = normalizeModel(active.preferences.model, selectionPlan(active, snapshot), active.routing);
    if (model !== active.preferences.model) void active.updatePreferences({ ...active.preferences, model }).catch(error => toast(error.message));
    else void models(active).catch(error => toast(error.message));
    void active.refreshQuota();
  }
  if (!active && entering !== uid) { entering = uid; const version = generation; void enter(snapshot, version).catch(error => { if (version === generation) { entering = ''; releaseBoot();reportStartupError(error,'main.js:enter'); $('#authMsg').textContent = error.message; if (!optimistic) { $('#chatScreen').classList.add('hidden'); $('#auth').classList.remove('hidden'); } toast(error.message); } }); }
}
window.addEventListener('online', () => { active?.flush(); if (active) void startupAsyncStep('quota-tracker',()=>active.refreshQuota()); });
$('#sideUsage').onclick = $('#usageLink').onclick = $('#tokenStrip').onclick = $('#usageRow').onclick = guard(async () => {
  ui.closeTokens?.();
  const state = current(), storage = await storageStatus(state.uid), snapshot = state.controller.snapshot();
  const body=$('#usageBody'),status=await state.pool.quota.status(),policy=getPlan(status.plan);
  renderUsageDashboard(body,{uid:state.uid,engine:state.pool,chat:snapshot.chat||{},messages:snapshot.messages,status,policy,storage,contextLimit:getModel(state.preferences.model,state.routing).context||1000000});
  const actions=element('div','usage-modal-actions');body.append(actions);
  actions.append(button('Сжать контекст', guard(async () => {
    if (!window.confirm('Сжатие вызывает модель и учитывается как отдельный платный запрос. Продолжить?')) return;
    ui.closeLayer('layerUsage'); await state.controller.compact(state.preferences); await state.refreshQuota();
  }), 'btn'), button('Посмотреть память модели', guard(() => showMemory(state)), 'btn'),button('Очистить старый контекст',guard(async()=>{if(confirm('Исключить старые сообщения из следующих запросов? Последние четыре и вся видимая история сохранятся.'))await state.controller.clearOldContext();}),'btn'));
  body.append(element('p','usage-modal-note','Сжатие — отдельный учитываемый запрос. API usage показывает расход, а не цену. При отсутствии usage точное число неизвестно; локальная оценка бюджета не выдаётся за фактический расход.'));ui.openLayer('layerUsage');
});
async function boot() {
try {
  initializeFirebase(); watchSession(snapshot=>{try{updateSession(snapshot);}catch(error){releaseBoot();reportStartupError(error,'main.js:updateSession');}}); void installAndroid().catch(error => toast(error.message));
  await waitForInitialSession(); updateSession(session());
markStartup('ready');
} catch (error) { releaseBoot(); $('#auth').classList.remove('hidden'); $('#authMsg').textContent = error.message; markStartup('failed');reportStartupError(error,'main.js:boot'); }

}
void boot();

document.addEventListener('pointerup', event => { if ((active?readPersonalSettings(active.uid).haptics!==false:true) && Capacitor.isNativePlatform() && event.pointerType === 'touch' && event.target.closest('button:not(:disabled)')) void Haptics.impact({ style: ImpactStyle.Light }).catch(error => console.warn(error.name)); }, { passive: true });

async function showMemory(state) {
  const chat=state.controller.snapshot().chat;
  if(!chat?.memory&&chat?.conversationMemory){const memory=chat.conversationMemory,body=$('#usageBody'),text=element('textarea','memory-editor');text.readOnly=true;text.value=memory.summary||'Старых сообщений пока нет: модель получает недавнюю переписку целиком.';body.replaceChildren(element('h3','','Память этого диалога'),element('p','hint','До 12 последних сообщений, автоматическая выжимка старых и извлечение фрагментов по текущему вопросу. Выжимка с потерями; полные оригиналы остаются в истории. Между разными чатами память не переносится.'),text,element('p','tiny','Старых сообщений: '+memory.coveredMessages+' · Недавних: '+memory.recentMessages));ui.openLayer('layerUsage');return;}
  const memory=chat?.memory;
  if (!memory) { toast('Контекст ещё не сжат'); return; }
  const body = $('#usageBody'), input = element('textarea', 'memory-editor'); input.value = memory.summary;
  input.maxLength = 40000; input.setAttribute('aria-label', 'Память модели');
  body.replaceChildren(element('h3', '', 'Память модели'), element('p', 'hint', 'Сжатие не является без потерь. История остаётся видимой, но модель получает эту память и свежие сообщения.'), input,
    button('Сохранить память', guard(async () => { await state.controller.editMemory(input.value); ui.closeLayer('layerUsage'); toast('Память сохранена'); }), 'btn primary'));
  ui.openLayer('layerUsage');
}

window.addEventListener('klee-before-data-change',e=>{if(active&&(active.sending||active.controller.activeCount))e.preventDefault();});
window.addEventListener('klee-history-change',()=>{if(active){void active.controller.newChat().then(()=>history(active));}});

window.addEventListener('klee-streams',()=>{if(!active)return;for(const row of document.querySelectorAll('.chatrow[data-chat-id]'))row.classList.toggle('is-working',!!active.controller.activeStreams?.[row.dataset.chatId]);void history(active);});

window.addEventListener('klee-drawer',()=>{if(active&&document.getElementById('sidebar').classList.contains('open'))void history(active);});


async function openNotificationTarget(){if(!active||!active.ready)return;const id=window.KleeBackgroundBridge?.consumeChatTarget?.();if(id)try{await active.controller.open(id);ui.closeDrawer();}catch(error){toast(error.message);}}
window.addEventListener('klee-notification-target',()=>void openNotificationTarget());document.addEventListener('visibilitychange',()=>{if(!document.hidden)void openNotificationTarget();});

window.addEventListener('klee-toggle-theme',()=>{if(active)void active.updatePreferences({...active.preferences,theme:document.documentElement.dataset.theme==='dark'?'light':'dark'}).catch(e=>toast(e.message));});

// Account switches tear down the previous UID before any new messages are rendered.
window.addEventListener('klee-before-account-switch',()=>{active?.pool?.abort();});
$('#sideProfile').setAttribute('role','button');$('#sideProfile').tabIndex=0;
const showAccounts=()=>{ui.closeDrawer?.();void startupAsyncStep('account-switcher',async()=>{const m=await import('./account-ui.js');return m.openAccountPicker(ui);});};
$('#sideProfile').onclick=showAccounts;$('#sideProfile').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();showAccounts();}};

const savedAccountEntry=button('Сохранённые аккаунты',showAccounts,'btn account-add');savedAccountEntry.id='authSavedAccounts';document.querySelector('#auth .authcard')?.append(savedAccountEntry);

function openSettings(state){if(!state.settings)throw new Error('Настройки недоступны: повторите запуск; см. сообщение ошибки');return state.settings.open();}
markStartup('bound');
