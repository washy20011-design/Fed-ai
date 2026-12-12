import {fuzzyFilterList,modelSearchItem} from './fuzzy-search.js';
import {exportPortableBackup,choosePortableBackup} from './portable-backup.js';
import {mountAdminShell,adminAction,adminUserCard} from './admin-shell.js';
import {mountAdminVault} from './admin-vault.js';
import {mountContextEditor,mountPromoManager} from './admin-sections.js';
import { gatewayFetch } from './llm.js';
import { KeyEngine } from './key-engine.js';
import { mountConnectionForm, routingKeySelect } from './key-pool-ui.js';
import { loadSettings } from './store.js';
import { saveBlob } from './download.js';
import { collection, doc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, query, orderBy, limit, startAfter, getCountFromServer, writeBatch, where } from 'firebase/firestore';
import { initializeFirebase, requireUser, requireAdmin, requireAdminDisplay, adminSetQuota, readModelsRouting, publishModelsRouting, safeGetDoc, safeGetDocs } from './firebase.js';
import { $, element, button, guard, toast } from './ui.js';
import { backDispatcher } from './android.js';

import { PROFILE_PLANS, normalizePlan, createUsage, resetExpiredUsage, normalizeUsage, getPlan, sanitizeModelsRouting, createCustomModel, getModelCatalog } from './config.js';

const COLLECTIONS = ['systemModels', 'systemConfig', 'products', 'promoCodes', 'announcements'];
export function mountAdmin({ ui, uid, authorize, openSettings, vault, quota, getAdminOptions, onAdminOptions, isMeteringBusy }) {
  let shell;
  let disposed = false, lastUser, loadedUsers = [], searchText = '', gateway;
  const gatewayEngine = new KeyEngine(uid, { assertOwner: requireUser, fetchImpl: gatewayFetch });
  let gatewayModel, routingEditor, privateVault;
  const db = initializeFirebase().db;
  async function admin() {
    if (disposed) throw new Error('Профиль изменился');
    await authorize(uid); await requireAdmin(uid);
  }
  async function displayAccess() {
    if (disposed) throw new Error('Профиль изменился');
    await authorize(uid); await requireAdminDisplay(uid);
  }
  async function audit(action, target) { await addDoc(collection(db, 'adminAudit'), { actor: uid, action, target, createdAt: new Date().toISOString() }); }
  function close(force = false) { if (force !== true && routingEditor?.dirty && !window.confirm('Закрыть без сохранения маршрутизации?')) return;shell?.dispose();shell=undefined; routingEditor?.dispose(); routingEditor = undefined; gateway?.dispose(); gateway = undefined;privateVault?.dispose();privateVault=undefined; $('#admin').classList.remove('open'); }
  const back = backDispatcher.register(() => { if (!$('#admin').classList.contains('open')) return false;if(shell?.back())return true; close(); return true; }, 90);
  $('#adminClose').onclick = close;
  function adminLayer(...args){const panel=ui.createLayer(...args);panel.layer.classList.add('admin-subscreen');return panel;}
  async function editJSON(group, id = '', value = {}) {
    await displayAccess(); if (group === 'systemConfig' && ['api_gateway','models_routing'].includes(id)) throw new Error('Используйте отдельную форму шлюза или маршрутизации');
    const panel = adminLayer('layerAdminEditor', group + ' / документ');
    const name = element('input', 'local-search'); name.value = id; name.placeholder = 'ID документа';
    const text = element('textarea', 'local-search'); text.rows = 15; text.value = JSON.stringify(value, null, 2);
    panel.body.append(name, text, element('p', 'hint', 'Только конфигурация и метаданные. API-ключи вводите только в блок подключения: он шифрует их локально.'),
      button('Сохранить', guard(async () => {
        await admin(); const key = name.value.trim(); if (!key || key.includes('/')) throw new Error('Некорректный ID');
        if (group === 'systemConfig' && ['api_gateway','models_routing'].includes(key)) throw new Error('Используйте отдельный редактор шлюза или маршрутизации');
        const data = JSON.parse(text.value); if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('Нужен JSON-объект');
        if (/"(apiKey|api_key|githubToken|accessToken|password|secret)"\s*:/i.test(text.value)) throw new Error('Не сохраняйте секреты в общедоступной конфигурации');
        if (new TextEncoder().encode(text.value).length > 45000) throw new Error('Документ больше 45 КБ');
        await setDoc(doc(db, group, key), data); await audit('save:' + group, key); panel.remove(); await listGroup(group);
      }), 'btn primary'), button('Удалить документ', guard(async () => { await admin(); if (!id || !window.confirm('Удалить документ ' + id + '?')) return; await deleteDoc(doc(db, group, id)); await audit('delete:' + group, id); panel.remove(); await listGroup(group); })));
    panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerAdminEditor');
  }
  async function listGroup(group) {
    if (!COLLECTIONS.includes(group)) throw new Error('Раздел недоступен'); await displayAccess();
    const panel = document.getElementById('layerAdminList') ? null : adminLayer('layerAdminList', group);
    const body = panel?.body || $('#layerAdminList .sheet-body'); body.replaceChildren(); let last;
    body.append(button('Добавить документ', guard(() => editJSON(group)), 'btn primary'));
    const list = element('div'), more = button('Загрузить ещё', guard(load), 'btn'); body.append(list, more);
    async function load() {
      await displayAccess(); const snapshot = await safeGetDocs(query(collection(db, group), orderBy('__name__'), ...(last ? [startAfter(last)] : []), limit(100)));
      for (const row of snapshot.docs) list.append(adminAction(row.id,() => editJSON(group,row.id,row.data())));
      last = snapshot.docs.at(-1); more.disabled = snapshot.size < 100;
    }
    await load(); ui.openLayer('layerAdminList');
  }
  async function editUser(row) {
    await displayAccess(); const panel = adminLayer('layerUserEditor', row.id), form = element('form'), data = row.data();
    const inputs = {};
    for (const [key, label] of [['name', 'Имя'], ['role', 'Роль'], ['plan', 'Тариф'], ['balance', 'Баланс'], ['fileLimitBytes', 'Лимит файлов, байт']]) {
      const wrapper = element('label', 'authfield', label); let input;
      if (key === 'role' || key === 'plan') { input = element('select'); for (const value of key === 'role' ? ['user', 'moderator', 'admin', 'owner'] : PROFILE_PLANS) { const option = element('option', '', value); option.value = value; input.append(option); } }
      else input = element('input'); input.value = data[key] ?? (key === 'balance' ? 0 : key === 'fileLimitBytes' ? 1073741824 : ''); wrapper.append(input); form.append(wrapper); inputs[key] = input;
    }
    inputs.role.onchange = () => { if (inputs.role.value === 'admin' && Number(inputs.fileLimitBytes.value) === 1073741824) inputs.fileLimitBytes.value = '1073741824'; };
    const blockedRow = element('label', 'check-label'), blocked = element('input'); blocked.type = 'checkbox'; blocked.checked = !!data.disabled; blockedRow.append(blocked, document.createTextNode('Заблокирован')); form.append(blockedRow);
    form.append(button('Сохранить', guard(async event => {
      event.preventDefault(); await admin(); const balance = Number(inputs.balance.value), size = Number(inputs.fileLimitBytes.value);
      if (!Number.isFinite(balance) || balance < 0 || !Number.isSafeInteger(size) || size < 0 || size > 1073741824) throw new Error('Некорректный баланс/лимит');
      await updateDoc(doc(db, 'users', row.id), { name: inputs.name.value.slice(0, 120), role: inputs.role.value, plan: inputs.plan.value, balance, fileLimitBytes: size, disabled: blocked.checked, updatedAt: new Date().toISOString() });
      await audit('update:user', row.id); panel.remove(); toast('Профиль обновлён');
    }), 'btn primary'), button('Удалить профиль Firestore', guard(async () => {
      await admin(); if (!window.confirm('Удалить документ профиля? Firebase Auth-аккаунт НЕ будет удалён: для этого требуется доверенный Admin SDK.')) return;
      await deleteDoc(doc(db, 'users', row.id)); await audit('delete:profile', row.id); panel.remove();
    })));
    panel.body.append(element('p', 'tiny', data.email || ''), button('Лимиты токенов', guard(() => editQuota(row.id, data)), 'btn'), form); panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerUserEditor');
  }
  async function settleOwnQuota(targetUid) {
    if (targetUid !== uid || !quota) return;
    if (isMeteringBusy?.()) throw new Error('Дождитесь завершения своего запроса');
    const result = await quota.flush();
    if (result.pending) throw new Error('Сначала синхронизируйте ожидающий расход');
  }
  async function editQuota(targetUid, profile) {
    await displayAccess(); await settleOwnQuota(targetUid);
    const row = await safeGetDoc(doc(db, 'users', targetUid, 'usage', 'quota'));
    const plan = normalizePlan(profile.plan), value = resetExpiredUsage(row.exists() ? row.data() : null, plan);
    const panel = adminLayer('layerAdminQuota', 'Лимиты токенов · ' + targetUid);
    panel.body.dataset.testid = 'quota-editor';
    const policy = getPlan(plan);
    panel.body.append(element('p', 'hint', `${plan}: ${policy.windowTokens.toLocaleString('ru-RU')} / ${policy.windowMs / 3600000} ч · ${policy.weekTokens.toLocaleString('ru-RU')} / 7 дней. Время — целое число миллисекунд Unix. Изменения записываются с аудитом.`));
    const form = element('form'), fields = {};
    for (const [key, title] of [['windowUsed','Потрачено в окне'],['weekUsed','Потрачено за неделю'],['windowStartedAt','Начало окна (мс)'],['windowResetAt','Сброс окна (мс)'],['weekStartedAt','Начало недели (мс)'],['weekResetAt','Сброс недели (мс)']]) {
      const label = element('label', 'authfield', title), input = element('input');
      input.type = 'number'; input.min = '0'; input.step = '1'; input.required = true; input.name = key; input.value = String(value[key]);
      label.append(input); form.append(label); fields[key] = input;
    }
    const status = element('p', 'hint'); status.setAttribute('role', 'status');
    let saving = false;
    async function write(next) {
      if (saving) return; saving = true;
      try {
        await admin();
        await settleOwnQuota(targetUid);
        next.updatedAt = Date.now();
        if (!normalizeUsage(next)) throw new Error('Нужны неотрицательные безопасные целые числа и сброс позже начала');
        await adminSetQuota(uid, targetUid, next);
        for (const [key, input] of Object.entries(fields)) input.value = String(next[key]);
        status.textContent = 'Лимиты сохранены'; toast('Лимиты сохранены');
      } finally { saving = false; }
    }
    const submit = element('button', 'btn primary', 'Сохранить лимиты'); submit.type = 'submit'; form.append(submit);
    form.onsubmit = event => {
      event.preventDefault();
      void write({ ...Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value.trim() === '' ? NaN : Number(input.value)])), updatedAt: Date.now() }).catch(error => { status.textContent = error.message; });
    };
    const resets = element('div', 'key-actions');
    for (const [kind, title] of [['window','Сбросить окно'],['week','Сбросить неделю'],['both','Сбросить оба лимита']]) resets.append(button(title, guard(async () => {
      if (!window.confirm(title + ' для ' + targetUid + '? Несинхронизированные события другого устройства могут прийти позже.')) return;
      await admin();
      await settleOwnQuota(targetUid);
      const latest = await safeGetDoc(doc(db, 'users', targetUid, 'usage', 'quota'));
      const next = resetExpiredUsage(latest.exists() ? latest.data() : null, plan), fresh = createUsage(plan);
      for (const prefix of kind === 'both' ? ['window', 'week'] : [kind]) {
        next[prefix + 'Used'] = 0; next[prefix + 'StartedAt'] = fresh[prefix + 'StartedAt']; next[prefix + 'ResetAt'] = fresh[prefix + 'ResetAt'];
      }
      await write(next);
    }), 'btn'));
    panel.body.append(form, resets, status, element('p', 'hint', 'Квоты управляются клиентом, не являются защищённым биллингом. Сброс начинает новый интервал; события, начатые до него, в этот интервал не включаются.'));
    panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerAdminQuota');
  }
  function previewControls(body) {
    if (!quota || !onAdminOptions || !getAdminOptions) return;
    const values = getAdminOptions(), card = element('section', 'card'), form = element('form');
    card.dataset.testid = 'admin-quota-options';
    card.append(element('h3', '', 'Проверка тарифов и лимитов'));
    const label = element('label', 'authfield', 'Предпросмотр тарифа'), select = element('select'); select.name = 'adminPreviewPlan';
    for (const value of ['', 'basic', 'lite', 'pro']) { const option = element('option', '', value || 'Мой тариф'); option.value = value; select.append(option); }
    select.value = values.previewPlan || ''; label.append(select); form.append(label);
    const bypassLabel = element('label', 'check-label'), bypass = element('input'); bypass.type = 'checkbox'; bypass.name = 'adminBypass'; bypass.checked = values.bypass;
    bypassLabel.append(bypass, document.createTextNode('Обход: все модели, без списания обоих лимитов')); form.append(bypassLabel);
    const save = element('button', 'btn primary', 'Применить режим проверки'); save.type = 'submit'; const status = element('p', 'hint'); status.setAttribute('role', 'status'); form.append(save, status);
    form.onsubmit = event => { event.preventDefault(); save.disabled = true; void (async () => {
      await admin(); await onAdminOptions({ bypass: bypass.checked, previewPlan: select.value || undefined });
      status.textContent = 'Применено только к текущему сеансу. Firestore-тариф не изменён.';
    })().catch(error => { status.textContent = error.message; }).finally(() => { save.disabled = false; }); };
    card.append(form, element('p', 'hint', 'Предпросмотр меняет доступные модели и политику лимитов. Отключите обход для проверки блокировок. Режим не сохраняется после перезапуска; права каждый раз подтверждаются сервером.'));
    body.append(card, button('Мои лимиты токенов', guard(async () => { await displayAccess(); const row = await safeGetDoc(doc(db, 'users', uid)); await editQuota(uid, row.data()); }), 'row'));
  }

  function drawUsers() {
    const list = $('#adminUserList'); if (!list) return; list.replaceChildren();
    for (const row of loadedUsers) list.append(adminUserCard(row,{onEdit:editUser,onQuota:editQuota}));
  }
  async function loadUsers(reset = false) {
    await displayAccess(); if (reset) { lastUser = null; loadedUsers = []; }
    if (searchText.startsWith('uid:')) { const id = searchText.slice(4).trim(); if (!id || id.includes('/')) throw new Error('Некорректный UID'); const row = await safeGetDoc(doc(db, 'users', id)); loadedUsers = row.exists() ? [row] : []; drawUsers(); $('#adminUsersMore').disabled = true; return; }
    const field = searchText ? searchText.includes('@') ? 'email' : 'name' : '__name__';
    const filters = searchText ? [where(field, '>=', searchText), where(field, '<=', searchText + '\uf8ff')] : [];
    const snapshot = await safeGetDocs(query(collection(db, 'users'), ...filters, orderBy(field), ...(lastUser ? [startAfter(lastUser)] : []), limit(100)));
    loadedUsers.push(...snapshot.docs); lastUser = snapshot.docs.at(-1); drawUsers(); $('#adminUsersMore').disabled = snapshot.size < 100;
  }
  async function payments() {
    await displayAccess(); const panel = adminLayer('layerPayments', 'Заявки на тариф');
    const snapshot = await safeGetDocs(query(collection(db, 'paymentRequests'), orderBy('createdAt', 'desc'), limit(100)));
    for (const row of snapshot.docs) {
      const data = row.data(), card = element('section', 'card'); card.append(element('p', '', `${data.uid} · ${data.productId || data.plan} · ${data.status}`));
      card.append(button('Одобрить и назначить тариф', guard(async () => {
        await admin(); const product = data.productId ? (await safeGetDoc(doc(db, 'products', data.productId))).data() : { plan: data.plan };
        if (!PROFILE_PLANS.includes(product?.plan)) throw new Error('У товара не задан корректный plan');
        if (!window.confirm('Вы проверили оплату вне приложения? Подтвердить вручную?')) return;
        const batch = writeBatch(db); batch.update(doc(db, 'users', data.uid), { plan: product.plan, updatedAt: new Date().toISOString() }); batch.update(doc(db, 'paymentRequests', row.id), { status: 'approved', reviewedBy: uid }); await batch.commit(); await audit('approve:payment', row.id); card.remove();
      })), button('Отклонить', guard(async () => { await admin(); await updateDoc(doc(db, 'paymentRequests', row.id), { status: 'rejected', reviewedBy: uid }); await audit('reject:payment', row.id); card.remove(); })));
      panel.body.append(card);
    }
    panel.body.append(element('p', 'hint', 'Показаны последние 100 заявок. Это ручная обработка, не эквайринг.')); panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerPayments');
  }
  async function logs() {
    await displayAccess(); const panel = adminLayer('layerAudit', 'Журнал администратора');
    const snapshot = await safeGetDocs(query(collection(db, 'adminAudit'), orderBy('createdAt', 'desc'), limit(100)));
    for (const row of snapshot.docs) panel.body.append(element('p', 'tiny', JSON.stringify(row.data())));
    panel.layer.addEventListener('fed-close', () => setTimeout(() => panel.remove(), 330), { once: true }); ui.openLayer('layerAudit');
  }
  async function createUser() {
    await displayAccess(); const panel = adminLayer('layerCreateUser', 'Новый пользователь');
    const form = element('form'), inputs = {};
    for (const [key, label, type] of [['name','Имя','text'],['email','Email','email'],['password','Начальный пароль','password']]) { const row = element('label', 'authfield', label), input = element('input'); input.name = key; input.type = type; input.required = true; input.autocomplete = 'off'; row.append(input); form.append(row); inputs[key] = input; }
    const submit = element('button', 'btn primary', 'Создать'); submit.type = 'submit'; form.append(submit);
    form.onsubmit = event => { event.preventDefault(); submit.disabled = true; void (async () => {
      await admin(); const { initializeApp, deleteApp } = await import('firebase/app'); const { initializeAuth, inMemoryPersistence, createUserWithEmailAndPassword } = await import('firebase/auth'); const { firebaseConfig } = await import('./firebase.js');
      const secondary = initializeApp(firebaseConfig, 'admin-create-' + crypto.randomUUID());
      try {
        const temporary = initializeAuth(secondary, { persistence: inMemoryPersistence });
        if (import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true') { const { connectAuthEmulator } = await import('firebase/auth'); connectAuthEmulator(temporary, 'http://127.0.0.1:9099', { disableWarnings: true }); }
        const created = (await createUserWithEmailAndPassword(temporary, inputs.email.value.trim(), inputs.password.value)).user;
        await admin(); await setDoc(doc(db, 'users', created.uid), { email: created.email, name: inputs.name.value.trim().slice(0,120), role: 'user', plan: 'none', disabled: false, balance: 0, fileLimitBytes: 1073741824, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        await audit('create:user', created.uid); panel.remove(); await loadUsers(true); toast('Пользователь создан');
      } finally { await deleteApp(secondary); }
    })().catch(error => toast('Создание не завершено: ' + error.message + '. Если Auth-аккаунт уже появился, не создавайте дубликат.')).finally(() => { inputs.password.value = ''; submit.disabled = false; }); };
    panel.body.append(form); panel.layer.addEventListener('fed-close', () => { inputs.password.value = ''; setTimeout(() => panel.remove(),330); }, { once:true }); ui.openLayer('layerCreateUser');
  }
  async function backup() {
    await admin(); const result = { format: 'fed-ai-admin-v1', createdAt: new Date().toISOString(), collections: {} }; let size = 0;
    for (const name of [...COLLECTIONS, 'users']) {
      let last; const rows = [];
      do {
        await admin(); const snapshot = await safeGetDocs(query(collection(db, name), orderBy('__name__'), ...(last ? [startAfter(last)] : []), limit(100)));
        for (const row of snapshot.docs) { if (name === 'systemConfig' && row.id === 'api_gateway') continue; const data = row.data(), serialized = JSON.stringify(data); if (/"(apiKey|api_key|githubToken|password|secret)"\s*:/i.test(serialized)) throw new Error('Найдены секреты в конфигурации; сначала перенесите их в сейф'); size += serialized.length; if (size > 5 * 1024 ** 2 || rows.length >= 2000) throw new Error('Экспорт больше безопасного лимита 5 Ми символов/2000 документов раздела'); rows.push({ id: row.id, data }); }
        last = snapshot.size === 100 ? snapshot.docs.at(-1) : null;
      } while (last);
      result.collections[name] = rows;
    }
    await saveBlob(new Blob([JSON.stringify(result)], { type: 'application/json' }), 'fed-ai-admin-backup.json'); await audit('export:config', uid);
  }
  $('#restoreFile').onchange = guard(async () => {
    await admin(); const file = $('#restoreFile').files[0]; if (!file || file.size > 10 * 1024 ** 2) throw new Error('JSON резервной копии должен быть до 10 МиБ');
    const backup = JSON.parse(await file.text()); if (backup.format !== 'fed-ai-admin-v1' || !backup.collections || typeof backup.collections !== 'object') throw new Error('Неверный формат');
    const operations = [];
    for (const [name, rows] of Object.entries(backup.collections)) { if (![...COLLECTIONS,'users'].includes(name) || !Array.isArray(rows)) throw new Error('Недопустимый раздел'); for (const row of rows) { if (name === 'systemConfig' && row.id === 'api_gateway') throw new Error('Общий шлюз не восстанавливается через JSON; используйте форму подключения'); if (typeof row.id !== 'string' || !row.id || row.id.includes('/') || !row.data || typeof row.data !== 'object' || Array.isArray(row.data) || JSON.stringify(row.data).length > 45000) throw new Error('Некорректный документ'); operations.push({ ...row, ...(name === 'systemConfig' && row.id === 'models_routing' ? { data: sanitizeModelsRouting(row.data) } : {}), name }); } }
    if (operations.length > 5000 || !window.confirm('Заменить перечисленные документы? Восстановление выполняется пакетами, не одной транзакцией. Auth-аккаунты не создаются.')) return;
    let restored = 0;
    try { for (let offset=0;offset<operations.length;offset+=100) { await admin(); const batch=writeBatch(db); for (const item of operations.slice(offset,offset+100)) batch.set(doc(db,item.name,item.id),item.data); await batch.commit(); restored += Math.min(100,operations.length-offset); } await audit('restore:config', String(restored)); toast('Восстановлено документов: '+restored); }
    catch(error) { throw new Error('Восстановлено '+restored+' документов; остановлено: '+error.message); }
    finally { $('#restoreFile').value = ''; }
  });
  async function mountRoutingEditor(container) {
    let draft = sanitizeModelsRouting(await readModelsRouting(uid, { server: true }));
    let keys = await gatewayEngine.list(), family = 'all', query = '', dirty = false, saving = false, closed = false;
    const section = element('section', 'card'); section.dataset.testid = 'models-routing';
    section.append(element('h3', '', 'Модели и маршрутизация'), element('p', 'hint', 'Изменения применяются только по кнопке «Сохранить маршрутизацию». Здесь хранятся ID ключей, не их значения.'));
    const status = element('p', 'hint'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const tabs = element('div', 'model-family-tabs'), search = element('input', 'local-search'); search.type = 'search'; search.placeholder = 'Название или ID модели'; search.name = 'adminModelSearch'; search.maxLength = 200; search.setAttribute('aria-label', 'Поиск моделей администратора'); search.style.width = '100%';
    for (const [id, label] of [['all','Все'],['gemini','Gemini'],['gpt','GPT'],['claude','Claude'],['other','Другие']]) {
      const tab = button(label, () => { family = id; for (const node of tabs.children) node.setAttribute('aria-pressed', String(node.dataset.family === family)); draw(); }, 'model-family-tab');
      tab.dataset.family = id; tab.setAttribute('aria-pressed', String(id === family)); tabs.append(tab);
    }
    search.oninput = () => { query = search.value.trim().toLocaleLowerCase(); draw(); };
    const actions = element('div', 'routing-actions'), list = element('div'), quickDefaults = element('section', 'admin-quick-models');
    quickDefaults.dataset.adminQuickModels = '';
    quickDefaults.setAttribute('aria-label', '4 быстрые модели по умолчанию');
    function changed() { dirty = true; status.textContent = 'Есть несохранённые изменения'; }
    for (const [enabled, label] of [[true,'Включить все'],[false,'Выключить все']]) actions.append(button(label, () => { if (saving) return; for (const row of Object.values(draft.models)) row.enabled = enabled; changed(); draw(); }, 'btn'));
    const save = button('Сохранить маршрутизацию', () => {
      if (saving || closed) return; saving = true; save.disabled = true; draw();
      void (async () => {
        await admin(); const clean = sanitizeModelsRouting(draft);
        const result = await publishModelsRouting(uid, clean);
        if (closed) return;
        draft = sanitizeModelsRouting({ models: result.models, customModels: result.customModels, quickModels: result.quickModels, updatedAt: result.updatedAt }); dirty = false;
        status.textContent = result.cacheWarning ? 'Сохранено на сервере; локальный кеш не обновлён' : 'Маршрутизация сохранена'; draw();
      })().catch(error => { if (!closed) status.textContent = error.message; }).finally(() => { saving = false; if (!closed) { save.disabled = false; draw(); } });
    }, 'btn primary full-width'); save.dataset.saveRouting = '';
    const refresh = button('Обновить модели и ключи', () => {
      if (saving || (dirty && !window.confirm('Отменить несохранённые изменения маршрутизации?'))) return;
      void (async () => { await displayAccess(); const value = await readModelsRouting(uid, { server: true }), entries = await gatewayEngine.list(); if (closed) return; draft = sanitizeModelsRouting(value); keys = entries; dirty = false; status.textContent = 'Конфигурация обновлена'; draw(); })().catch(error => { if (!closed) status.textContent = error.message; });
    }, 'btn'); actions.append(save, refresh);
    const add = element('form'); add.dataset.testid = 'custom-model-form';
    const idField = element('input', 'local-search'); idField.name = 'customModelId'; idField.placeholder = 'ID пользовательской модели'; idField.required = true; idField.maxLength = 200; idField.setAttribute('aria-label','ID пользовательской модели');
    const nameField = element('input', 'local-search'); nameField.name = 'customModelName'; nameField.placeholder = 'Название'; nameField.required = true; nameField.maxLength = 120; nameField.setAttribute('aria-label','Название пользовательской модели');
    const submit = element('button', 'btn', 'Добавить свою модель'); submit.type = 'submit';
    const idWrapper = element('label', 'form-field', 'ID пользовательской модели'), nameWrapper = element('label', 'form-field', 'Название модели');
    idWrapper.append(idField); nameWrapper.append(nameField);
    add.append(idWrapper, nameWrapper, submit, element('p', 'hint', 'Новая модель добавляется включённой, с auto и тарифом Pro. Имя/ID не подтверждают доступность модели у провайдера.'));
    add.onsubmit = event => { event.preventDefault(); if (saving) return; try {
      const model = createCustomModel({ id: idField.value.trim(), name: nameField.value.trim() });
      draft = sanitizeModelsRouting({ ...draft, customModels: [...draft.customModels, model] });
      idField.value = ''; nameField.value = ''; changed(); draw();
    } catch (error) { status.textContent = error.message; } };
    function drawQuickDefaults() {
      quickDefaults.replaceChildren(element('h4', '', '4 быстрые модели по умолчанию'), element('p', 'hint', 'Используются, пока пользователь не настроил собственные слоты. Сохраняются вместе с маршрутизацией.'));
      const fields = element('div', 'quick-model-grid'), catalog = getModelCatalog(draft);
      for (let i = 0; i < 4; i++) {
        const field = element('label', 'form-field', 'Слот ' + (i + 1)), select = element('select');
        select.name = 'adminQuickModel' + (i + 1); select.dataset.adminQuickSlot = String(i);
        for (const model of catalog) {
          const enabled = draft.models[model.id]?.enabled !== false;
          if (!enabled && model.id !== draft.quickModels[i]) continue;
          const option = element('option', '', model.name + (enabled ? '' : ' · выключена'));
          option.value = model.id; option.disabled = !enabled; select.append(option);
        }
        select.value = draft.quickModels[i]; select.disabled = saving;
        select.onchange = () => { if (!saving) { draft.quickModels[i] = select.value; changed(); } };
        field.append(select); fields.append(field);
      }
      quickDefaults.append(fields);
    }
    function draw() {
      if (closed) return; list.replaceChildren();
      drawQuickDefaults();
      const models = fuzzyFilterList(getModelCatalog(draft).filter(model => family==='all'||(family==='other'?!['gemini','gpt','claude'].includes(model.family):model.family===family)).map(modelSearchItem),query);
      list.append(element('p', 'hint', 'Моделей: ' + models.length));
      for (const model of models) {
        const card = element('div', 'routing-model-row'); card.dataset.routingModel = model.id;
        const route = draft.models[model.id], toggle = button(route.enabled ? '−' : '+', () => { if (saving) return; route.enabled = !route.enabled; changed(); draw(); }, 'routing-toggle');
        toggle.setAttribute('aria-label', (route.enabled ? 'Отключить ' : 'Включить ') + model.name);
        toggle.title = (route.enabled ? 'Отключить ' : 'Включить ') + model.name;
        toggle.setAttribute('aria-pressed', String(route.enabled)); toggle.dataset.toggleModel = model.id;
        const top = element('div', 'routing-model-top'), info = element('div', 'routing-model-info');
        info.append(element('strong', '', model.name), element('div', 'routing-model-id', model.id), element('span', 'model-plan-badge', model.minPlan), element('span', 'tiny', route.enabled ? ' · включена' : ' · выключена'));
        top.append(info, toggle);
        const lower = element('div', 'routing-select-wrap'), select = routingKeySelect(route.keyId, keys); select.disabled = saving;
        select.onchange = () => { if (saving) return; route.keyId = select.value; changed(); }; lower.append(select);
        const controls = element('div', 'routing-actions');
        if (draft.customModels.some(item => item.id === model.id)) controls.append(button('Удалить свою модель', () => {
          if (saving || !window.confirm('Удалить пользовательскую модель из каталога?')) return;
          draft.customModels = draft.customModels.filter(item => item.id !== model.id); delete draft.models[model.id]; draft.quickModels = draft.quickModels.map(id => id === model.id ? getModelCatalog(draft)[0].id : id); changed(); draw();
        }, 'btn'));
        card.append(top, lower); if (controls.childElementCount) card.append(controls); list.append(card);
      }
    }
    section.append(quickDefaults, tabs, search, actions, status, add, list); container.append(section); draw();
    return { get dirty() { return dirty; }, async refreshKeys() { const entries = await gatewayEngine.list(); if (!closed) { keys = entries; draw(); } }, dispose() { closed = true; section.remove(); } };
  }

  async function open() {
    await displayAccess();shell?.dispose();shell=undefined; ui.closeDrawer(); $('#admin').classList.add('open'); const body = $('#paneAdmin'); body.replaceChildren(element('h3', '', 'Firebase · управление'), element('p', 'hint', 'Баланс шлюза и локальный расход — разные величины. Счётчики обновляются автоматически; ручной лимит учитывает только известные этому устройству токены.'));
    gateway?.dispose();
    gatewayModel = (await loadSettings(uid)).model;
    gateway = mountConnectionForm({ container: body, uid, engine: gatewayEngine, getModel: () => gatewayModel, onSaved: async () => { await routingEditor?.refreshKeys(); } });
    void gateway.refresh();
    routingEditor?.dispose();
    void Promise.resolve().then(()=>mountRoutingEditor(keysSection)).then(editor => { if (disposed || !$('#admin').classList.contains('open')) editor?.dispose(); else routingEditor = editor; }).catch(() => { if (!disposed) body.append(element('p', 'hint', 'Маршрутизация временно недоступна; сохранение требует связи с сервером.')); });
    const keysSection=element('div','admin-key-model-section');for(const n of [...body.children])keysSection.append(n);body.append(keysSection);
    const sectionTabs=element('div','model-family-tabs'),contextSection=element('div'),promoSection=element('div');contextSection.hidden=true;promoSection.hidden=true;
    body.prepend(sectionTabs);body.append(contextSection,promoSection);let contextMount,promoMount;
    for(const [title,pane]of [['Ключи и модели',keysSection],['Контекст и лимиты',contextSection],['Промокоды',promoSection]]){const tab=button(title,guard(async()=>{await displayAccess();for(const node of [keysSection,contextSection,promoSection])node.hidden=node!==pane;if(pane===contextSection&&!contextMount)contextMount=await mountContextEditor(pane,{uid});if(pane===promoSection&&!promoMount)promoMount=await mountPromoManager(pane,{uid});}),'btn');sectionTabs.append(tab);}
    if(vault){privateVault?.dispose();privateVault=mountAdminVault(keysSection,{ui,uid,vault});}
    keysSection.append(button('Экспорт JSON: чаты и файлы',guard(async()=>{await admin();await exportPortableBackup(uid);}), 'btn'),button('Восстановить JSON-копию',guard(async()=>{await admin();if(isMeteringBusy?.())throw new Error('Сначала остановите запросы');choosePortableBackup(uid);}), 'btn'));
    previewControls(keysSection);
    const stats = element('p', 'desc'); body.append(stats);
    void Promise.all(['users', 'products', 'paymentRequests'].map(name => getCountFromServer(collection(db, name)))).then(counts => { if (!disposed) stats.textContent = counts.map((value, index) => ['Профилей', 'Товаров', 'Заявок'][index] + ': ' + value.data().count).join(' · '); }).catch(() => { stats.textContent = 'Статистика недоступна без сервера'; });
    for (const group of COLLECTIONS) body.append(adminAction(group,() => listGroup(group)));
    body.append(adminAction('Заявки на оплату',payments), adminAction('Журнал действий',logs), adminAction('Экспорт конфигурации и профилей (без общего шлюза)',backup), adminAction('Восстановить конфигурацию/профили',() => $('#restoreFile').click()), element('p', 'hint', 'Чужие приватные ключи и чаты администратору недоступны. Управление Auth и платёжный процессинг не подменяются клиентскими документами.'));
    const users = $('#paneUsers'); users.replaceChildren(); const search = element('input', 'local-search'); search.placeholder = 'Префикс email/имени (регистр) или uid:UID'; let searchTimer; search.oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(guard(async () => { searchText = search.value.trim(); await loadUsers(true); }), 250); };
    const list = element('div'); list.id = 'adminUserList'; const more = button('Ещё 100 пользователей', guard(() => loadUsers()), 'btn'); more.id = 'adminUsersMore'; users.append(button('Создать пользователя', guard(createUser), 'btn primary'),search, list, more); void loadUsers(true).catch(() => { if (!disposed) list.textContent = 'Для списка пользователей требуется сервер. Панель доступна, данные не изменены.'; });
    sectionTabs.hidden=true;const systemSection=element('div');for(const n of [...body.children])if(![sectionTabs,keysSection,contextSection,promoSection].includes(n))systemSection.append(n);body.append(systemSection);
    const contextHost=element('div');contextHost.append(adminAction('Открыть настройки контекста',async()=>{if(!contextMount)contextMount=await mountContextEditor(contextHost,{uid});}));body.append(contextHost);
    const promoHost=element('div');promoHost.append(adminAction('Открыть промокоды',async()=>{if(!promoMount)promoMount=await mountPromoManager(promoHost,{uid});}));body.append(promoHost);
    contextSection.hidden=promoSection.hidden=true;shell=mountAdminShell({uid,body,users,onClose:close,sections:[['Пул ключей, провайдеры и модели','key',keysSection],['Контекст, глубина и лимиты','settings',contextHost],['Промокоды и пакеты','key',promoHost],['Система, журнал и диагностика','settings',systemSection]]});
  }
  $('#sideAdmin').onclick = guard(open);
  $('#segAdmin').onclick = () => { $('#paneAdmin').classList.remove('hidden'); $('#paneUsers').classList.add('hidden'); $('#segAdmin').classList.add('on'); $('#segUsers').classList.remove('on'); };
  $('#segUsers').onclick = () => { $('#paneUsers').classList.remove('hidden'); $('#paneAdmin').classList.add('hidden'); $('#segUsers').classList.add('on'); $('#segAdmin').classList.remove('on'); };
  return { dispose() { disposed = true; gatewayEngine.dispose(); back(); close(true); $('#paneAdmin').replaceChildren(); $('#paneUsers').replaceChildren(); } };
}
