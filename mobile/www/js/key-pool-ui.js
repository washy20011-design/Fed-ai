import {canViewApiMetrics} from './metrics-visibility.js';
import { isAdminProfile } from './config.js';
import { watchKeyMetrics, keyMetricRows } from './key-metrics.js';
import { element, button } from './ui.js';
import { getEnabledModels, normalizeModel, normalizeBaseUrl, isModelAvailable, modelMultiplier, DEFAULT_BASE_URL } from './config.js';
import { normalizeManualTokenLimit, loadSettings, loadSharedGatewayCache } from './store.js';
import { session, watchSession, watchSharedGateway } from './firebase.js';

export function modelSelect(selected, planId, routing) {
  const select = element('select'); select.name = 'model';
  for (const model of getEnabledModels(routing)) {
    const available = planId === undefined || isModelAvailable(model.id, planId, routing);
    const multiplier = planId === undefined ? 1 : modelMultiplier(model.id, planId, routing);
    const option = element('option', '', `${model.name}${multiplier === 2 ? ' ×2' : ''} · 1M ctx · vision${available ? '' : ' · Недоступно: ' + (model.requiredPlan === 'lite' ? 'Lite' : 'Pro')}`);
    option.value = model.id; option.disabled = !available; select.append(option);
  }
  const value = normalizeModel(selected, planId, routing);
  if (value === null) { const empty = element('option', '', 'Нет доступных моделей'); empty.value = ''; empty.disabled = true; select.prepend(empty); select.value = ''; select.disabled = true; }
  else select.value = value; return select;
}
export const GATEWAY_PRESETS = Object.freeze([
  ['Token Shop', 'https://token-shop.online/v1'], ['Ghostly', 'https://ai.ghostly.su/v1'], ['Target · резерв', 'https://api.target-app.shop/v1'], ['Tokify', 'https://tokify.sale/v1'], ['Anymodel', 'https://api.anymodel.xyz/v1'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'], ['OpenAI', 'https://api.openai.com/v1']
]);
function field(parent, title, type = 'text', value = '') {
  const wrapper = element('div', 'form-field'), label = element('label', '', title), input = element('input');
  input.id = 'gateway-field-' + crypto.randomUUID(); label.htmlFor = input.id;
  input.type = type; input.value = value; wrapper.append(label, input); parent.append(wrapper); return input;
}
function badgeText(entry) {
  if (!entry) return 'Новый ключ · не проверен';
  if (!entry.enabled) return 'Выключен';
  if (entry.status === 'error') return 'Нужна успешная проверка' + (entry.lastError ? ` · ${entry.lastError}` : '');
  const seconds = Math.max(0, Math.ceil(((entry.cooldownUntil || 0) - Date.now()) / 1000));
  if (seconds) return `Пауза · ${seconds} с${entry.lastError ? ` · ${entry.lastError}` : ''}`;
  return entry.status === 'temporary' ? 'Готов к повтору' : 'Готов';
}
export function mountConnectionForm({ container, uid, engine, getModel, onSaved = async () => {}, getSession = session }) {
  let disposed = false, suspended = false, busy = false, epoch = 0, controller, editor;
  let shared = true, editable = false, savedGateway, unwatchGateway;
  let list, form, save, check, stop, add, dirty = false;
  const section = element('section', 'card gateway-card'); section.dataset.testid = 'gateway-form';
  const heading = element('h3', '', 'Подключение API (Шлюз)');
  const description = element('p', 'hint', 'Проверяем подключение общего шлюза…');
  const status = element('p', 'hint'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const refreshButton = button('Обновить статус', () => { if (!dirty || window.confirm('Отменить несохранённые изменения и обновить форму?')) void refresh().then(() => updateMetrics()); }, 'btn');
  section.append(heading, description, status, refreshButton); container.append(section);
  function adminDisplay() {
    const snapshot = getSession();
    return snapshot.user?.uid === uid && isAdminProfile(snapshot.profile);
  }
  function clearEditor() {
    controller?.abort();
    if (editor) for (const input of editor.querySelectorAll('input')) input.value = '';
    editor?.remove(); editor = form = list = undefined; dirty = false;
  }
  function valid(token) { return !disposed && !suspended && token === epoch; }
  function assertEditor(token) {
    if (!valid(token) || !editable || (shared && !adminDisplay())) throw new DOMException('Операция остановлена', 'AbortError');
  }
  function setBusy(value) {
    busy = value;
    if (!form) return;
    form.setAttribute('aria-busy', String(value));
    for (const node of form.querySelectorAll('input, button')) node.disabled = value;
    if (stop) { stop.hidden = !value; stop.disabled = false; }
  }
  async function run(operation) {
    if (disposed || suspended || busy || !editable) return;
    const token = epoch; setBusy(true); status.textContent = '';
    try { await operation(token); }
    catch (error) {
      if (valid(token)) status.textContent = error.name === 'AbortError' ? 'Проверка остановлена' : 'Не удалось выполнить действие. Проверьте права, URL, ключи и сеть. Если шлюз менялся, обновите форму.';
    } finally { controller = undefined; if (valid(token)) setBusy(false); }
  }
  function drawMetrics(row, entry) {
    const box = row.querySelector('[data-key-metrics]'); if (!box) return;
    box.replaceChildren();if(!canViewApiMetrics(getSession(),uid))return;const state=element('p','tiny',entry?.status+' · пауза '+Math.max(0,Math.ceil(((entry?.cooldownUntil||0)-Date.now())/1000))+' с · '+(entry?.lastError||'без ошибки'));box.append(state);
    for (const [title, value] of keyMetricRows(entry?.metrics)) {
      const metric = element('div', 'key-metric-row');
      metric.append(element('span', 'key-metric-label', title), element('span', 'key-metric-value', value)); box.append(metric);
    }
  }
  async function updateMetrics() {
    if (!editable || busy || disposed || suspended || !canViewApiMetrics(getSession(),uid)) return;
    await run(async token => {
      controller = new AbortController();
      for (const entry of await engine.list()) {
        assertEditor(token); if (!entry.enabled) continue;
        try { await engine.refreshMetrics(entry.id, { signal: controller.signal }); } catch { if (controller.signal.aborted) break; }
      }
      assertEditor(token);
      const entries = await engine.list(); assertEditor(token);
      for (const row of list.children) drawMetrics(row, entries.find(entry => entry.id === row.dataset.keyId));
    });
  }
  let repainting = false, repaintAgain = false;
  async function repaintMetrics() {
    if (!list || disposed || suspended || !editable) return;
    if (repainting) { repaintAgain = true; return; }
    repainting = true; const token = epoch;
    try {
      const entries = await engine.list();
      if (!valid(token) || !list) return;
      for (const row of list.children) drawMetrics(row, entries.find(entry => entry.id === row.dataset.keyId));
    } catch { /* A background repaint must not reset unsaved form values or show an error toast. */ }
    finally { repainting = false; if (repaintAgain) { repaintAgain = false; void repaintMetrics(); } }
  }
  const unwatchMetrics = watchKeyMetrics(uid, () => { void repaintMetrics(); });
  function addRow(entry) {
    const row = element('section', 'key-card'); row.dataset.keyId = entry?.id || crypto.randomUUID();
    row.dataset.addedAt = String(entry?.addedAt ?? Date.now());
    const base = field(row, 'Base URL (база / шлюз)', 'url', entry?.baseUrl || savedGateway?.baseUrl || DEFAULT_BASE_URL);
    base.name = 'baseUrl'; base.required = true; base.autocapitalize = 'none'; base.spellcheck = false; base.autocomplete = 'url';
    const chips = element('div', 'gateway-presets'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Быстрый выбор базы');
    for (const [name, url] of GATEWAY_PRESETS) {
      const chip = button(name, () => { if (busy) return; base.value = url; dirty = true; base.dispatchEvent(new Event('input', { bubbles: true })); }, 'gateway-preset');
      chip.dataset.basePreset = name; chips.append(chip);
    }
    base.parentElement.append(chips);
    const label = field(row, 'Название', 'text', entry?.name || entry?.label || `Ключ ${list.children.length + 1}`); label.name = 'keyLabel'; label.maxLength = 100;
    const secret = field(row, 'API-ключ', 'password'); secret.name = 'apiKey'; secret.autocomplete = 'new-password';
    secret.autocapitalize = 'none'; secret.spellcheck = false;
    secret.placeholder = entry ? `${entry.maskedKey || '••••••••'} — пусто: оставить прежний` : 'Введите API-ключ';
    const manualLimit = field(row, 'Ручной лимит токенов ключа (опционально)', 'text', entry?.manualTokenLimit == null ? '' : String(entry.manualTokenLimit));
    manualLimit.name = 'manualTokenLimit'; manualLimit.inputMode = 'numeric'; manualLimit.placeholder = 'Например: 50 000 000';
    if(canViewApiMetrics(getSession(),uid))row.append(element('p', 'tiny', 'Локальный остаток: лимит минус известный расход этого ключа на устройстве. При оценке токенов показано ≈; другие устройства не учитываются.'));
    const enabledLabel = element('label', 'check-label'), enabled = element('input');
    enabled.type = 'checkbox'; enabled.name = 'keyEnabled'; enabled.checked = entry?.enabled !== false;
    enabledLabel.append(enabled, document.createTextNode('Включён')); row.append(enabledLabel);
    const info = element('div', 'key-info');
    const badge = element('p', 'tiny', badgeText(entry)); badge.dataset.keyStatus = '';
    const metrics = element('div', 'key-metrics'); metrics.dataset.keyMetrics = '';
    info.append(badge, metrics); row.append(info); drawMetrics(row, entry);
    const controls = element('div', 'key-actions');
    const show = button('Показать', () => void run(async token => {
      assertEditor(token);
      if (secret.type === 'password') {
        if (!secret.value && entry?.id) {
          const value = await engine.reveal(entry.id); assertEditor(token); secret.value = value;
        }
        secret.type = 'text'; show.textContent = 'Скрыть';
      } else { secret.type = 'password'; show.textContent = 'Показать'; }
    }));
    const remove = button('Удалить', () => { if (busy) return; secret.value = ''; row.remove(); dirty = true; });
    const test = button('Проверить', () => void run(async token => {
      if (!window.confirm('Сохранить пул и проверить этот ключ через GET /models на его базе? Генерация не запускается.')) return;
      const id = row.dataset.keyId;
      await persist(token); assertEditor(token); controller = new AbortController();
      await engine.testKey(id, getModel?.(), { signal: controller.signal }); assertEditor(token);
      const latest = await engine.list(); assertEditor(token);
      const currentRow = [...list.children].find(node => node.dataset.keyId === id);
      if (currentRow) { const entry = latest.find(item => item.id === id); currentRow.querySelector('[data-key-status]').textContent = badgeText(entry); drawMetrics(currentRow, entry); }
      status.textContent = 'Ключ проверен через GET /models на его Base URL';
    }));
    test.dataset.testKey = row.dataset.keyId;
    const reset=button('Сбросить паузу',()=>void run(async token=>{await engine.resetTemporary(row.dataset.keyId);assertEditor(token);await refresh();}));
    const calibrate=button('Калибровать остаток',()=>void run(async token=>{if(!canViewApiMetrics(getSession(),uid))throw new Error('Метрики доступны только Admin');const value=window.prompt('Текущий остаток ключа в токенах');if(value===null)return;const text=value.replace(/\s/g,'');if(!/^\d+$/.test(text))throw new Error('Некорректный остаток');await engine.calibrateBalance(row.dataset.keyId,Number(text));assertEditor(token);await refresh();}));
    controls.append(show,test,reset);if(canViewApiMetrics(getSession(),uid)){calibrate.dataset.adminKeyMetrics='';controls.append(calibrate);}controls.append(remove); row.append(controls); list.append(row);
  }
  function renderEditor(gateway, entries) {
    clearEditor(); savedGateway = gateway;
    editor = element('div', 'gateway-editor'); form = element('form'); form.autocomplete = 'off';
    list = element('div', 'gateway-key-list'); form.append(list);
    for (const entry of entries) addRow(entry);
    if (!entries.length) addRow();
    const actions = element('div', 'gateway-actions');
    add = button('+ Добавить ключ', () => { if (!busy) { addRow(); dirty = true; } });
    save = element('button', 'btn primary', 'Сохранить'); save.type = 'submit';
    check = button('Проверить ключи', () => void run(async token => {
      if (!window.confirm('Сохранить пул и проверить каждый ключ через GET /models? Генерация не запускается.')) return;
      await persist(token); assertEditor(token); controller = new AbortController();
      let completed = 0;
      const results = await engine.checkKeys(getModel?.(), { signal: controller.signal,
        onResult: () => { if (valid(token)) status.textContent = `Проверено ключей: ${++completed}`; }
      });
      assertEditor(token);
      const latest = await engine.list(); assertEditor(token);
      for (const row of list.children) { const entry = latest.find(entry => entry.id === row.dataset.keyId); row.querySelector('[data-key-status]').textContent = badgeText(entry); drawMetrics(row, entry); }
      status.textContent = `Проверка завершена: ${results.filter(row => row.ok).length} из ${results.length} успешны`;
    }));
    check.classList.add('full-width');
    stop = button('Остановить проверку', () => controller?.abort()); stop.hidden = true;
    actions.append(add, save, check, stop); form.append(actions);
    form.addEventListener('input', () => { dirty = true; });
    form.onsubmit = event => { event.preventDefault(); void run(async token => {
      await persist(token); assertEditor(token); status.textContent = shared ? 'Общий шлюз опубликован для всех пользователей' : 'Подключение сохранено на устройстве';
    }); };
    editor.append(form); section.insertBefore(editor, status); setBusy(busy);
  }
  async function persist(token) {
    assertEditor(token);
    const current = shared ? await loadSharedGatewayCache(uid) : await loadSettings(uid); assertEditor(token);
    if (shared && current && savedGateway && current.revision !== savedGateway.revision) throw new Error('Конфигурация изменилась');
    const baseUrl = current?.baseUrl || savedGateway?.baseUrl || DEFAULT_BASE_URL;
    const keys = [...list.children].map(row => {
      const old = current?.keys.find(entry => entry.id === row.dataset.keyId);
      const typed = row.querySelector('[name=apiKey]').value.trim(), key = typed || old?.key;
      if (!key || /\s/.test(key) || key.length > 8192) throw new Error('Некорректный ключ');
      const ownBase = normalizeBaseUrl(row.querySelector('[name=baseUrl]').value);
      const name = row.querySelector('[name=keyLabel]').value.trim() || 'API-ключ';
      const changedConnection = !!old && (key !== old.key || ownBase !== old.baseUrl);
      return { ...old, manualTokenLimit: normalizeManualTokenLimit(row.querySelector('[name=manualTokenLimit]').value), id: row.dataset.keyId, key, apiKey: key, baseUrl: ownBase, label: name, name,
        addedAt: old?.addedAt ?? Number(row.dataset.addedAt), enabled: row.querySelector('[name=keyEnabled]').checked,
        ...(changedConnection ? { status: 'active', cooldownUntil: 0, lastError: '' } : {}) };
    });
    await engine.saveConnection({ baseUrl, keys, ...(shared ? { expectedRevision: savedGateway?.revision ?? 0 } : {}) }); assertEditor(token);
    const gateway = shared ? await loadSharedGatewayCache(uid) : await loadSettings(uid);
    const entries = await engine.list(); assertEditor(token);
    renderEditor(gateway, entries); dirty = false; await onSaved();
  }
  async function reload() {
    if (disposed) return;
    suspended = false; const token = ++epoch; controller?.abort(); busy = false;
    clearEditor(); editable = false; description.textContent = 'Проверяем подключение общего шлюза…'; status.textContent = '';
    let connection, failure;
    try { connection = await engine.connectionStatus(); }
    catch (error) { failure = error; }
    if (!valid(token)) return;
    shared = connection?.shared !== false;
    editable = !shared || adminDisplay();
    description.textContent = shared
      ? connection?.configured ? `Общий шлюз подключён · ключей: ${connection.keyCount}. Ключи предоставляет администратор.` : 'Общий шлюз не настроен или временно недоступен. Обратитесь к администратору.'
      : 'Личное подключение. Автоматическое шифрование на устройстве, без мастер-пароля.';
    section.dataset.access = editable ? 'editor' : 'status';
    if (editable) {
      const gateway = shared ? await loadSharedGatewayCache(uid) : await loadSettings(uid);
      let entries = []; try { entries = await engine.list(); } catch { entries = (gateway?.keys || []).map(entry => ({ ...entry, key: undefined, apiKey: undefined, maskedKey: '••••••••' })); }
      if (!valid(token) || (shared && !adminDisplay())) return;
      renderEditor(gateway, entries);
      if (shared) description.textContent = 'Общий пул для всех активных пользователей. У каждого ключа своя база. Мастер-пароль не требуется. Сохранение требует сети и подтверждённых прав admin.';
    }
    if (failure && valid(token)) status.textContent = editable ? 'Можно опубликовать исправленный конфиг. Для сохранения нужны сеть и права admin.' : 'Проверка подключения временно недоступна.';
    if (shared && !unwatchGateway) {
      try { unwatchGateway = watchSharedGateway(uid, () => {
        if (disposed || suspended) return;
        if (editable && (dirty || busy)) { status.textContent = 'Общий шлюз обновлён. Обновите форму, если изменения внесены в другом окне.'; return; }
        void refresh();
      }); } catch { /* SDK session will retry through the profile watcher. */ }
    }
  }
  function refresh() {
    return reload().catch(() => { if (!disposed && !suspended) status.textContent = 'Не удалось прочитать локальное хранилище подключения. Данные не перезаписаны.'; });
  }
  let lastRole;
  const unwatch = watchSession(snapshot => {
    const role = snapshot.user?.uid === uid && !snapshot.profile?.disabled ? snapshot.profile?.role : null;
    const accessKey=[role,snapshot.profile?.plan,snapshot.profile?.isAdmin,snapshot.profileVerified].join(':');
    if(!canViewApiMetrics(getSession(),uid)){section.querySelectorAll('[data-key-metrics]').forEach(n=>n.replaceChildren());section.querySelectorAll('[data-admin-key-metrics]').forEach(n=>n.remove());}
    if (accessKey === lastRole) return; lastRole = accessKey;
    if (!role) { epoch++; clearEditor(); editable = false; section.dataset.access = 'status'; }
    if (!disposed && !suspended) void refresh();
  });
  return {
    refresh,
    clear() { suspended = true; epoch++; controller?.abort(); clearEditor(); status.textContent = ''; },
    dispose() { disposed = true; epoch++; controller?.abort(); clearEditor(); unwatch(); unwatchMetrics(); unwatchGateway?.(); savedGateway = undefined; section.remove(); }
  };
}

// Reusable control for Part 4 admin routing editor. Never reads/reveals a key value.
export function routingKeySelect(selected = 'auto', entries = []) {
  const select = element('select'); select.name = 'routingKeyId'; select.setAttribute('aria-label', 'Ключ для модели');
  const auto = element('option', '', 'Авто (общий пул)'); auto.value = 'auto'; select.append(auto);
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || entry.id === 'auto') continue;
    let domain; try { domain = new URL(normalizeBaseUrl(entry.baseUrl)).host; } catch { domain = 'база недоступна'; }
    const option = element('option', '', (entry.name || entry.label || entry.id) + ' · ' + domain + ' (' + (entry.maskedKey || '••••••••') + ')' + (entry.enabled === false ? ' · выключен' : ''));
    option.value = entry.id; select.append(option);
  }
  if (selected !== 'auto' && !entries.some(entry => entry?.id === selected)) {
    const missing = element('option', '', 'Привязанный ключ удалён — будет использован авто-пул'); missing.value = selected; select.append(missing);
  }
  select.value = selected; return select;
}
