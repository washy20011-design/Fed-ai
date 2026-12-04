import { Preferences } from '@capacitor/preferences';
import { DEFAULT_SETTINGS } from './config.js';
import {
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, query, where, orderBy, limit,
  settingsDoc, chatsCol, chatDoc, messagesCol, projectsCol, projectDoc, studioDoc, usageDoc, userDoc
} from './firebase.js';

const PREF_KEY = 'fed_ai_settings';
export function nowIso() { return new Date().toISOString(); }
export function monthKey(d = new Date()) { return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; }
export function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

export async function loadLocalSettings() {
  try {
    const { value } = await Preferences.get({ key: PREF_KEY });
    if (value) return { ...DEFAULT_SETTINGS, ...JSON.parse(value) };
  } catch {}
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {}
  return { ...DEFAULT_SETTINGS };
}
export async function saveLocalSettings(settings) {
  const clean = { ...settings };
  try { await Preferences.set({ key: PREF_KEY, value: JSON.stringify(clean) }); } catch {}
  try { localStorage.setItem(PREF_KEY, JSON.stringify(clean)); } catch {}
}
export async function loadSettings(uidValue) {
  const local = await loadLocalSettings();
  if (!uidValue) return local;
  try {
    const snap = await getDoc(settingsDoc(uidValue));
    if (snap.exists()) {
      const remote = { ...snap.data() };
      delete remote.githubToken; delete remote.apiKey;
      const merged = { ...local, ...remote };
      await saveLocalSettings(merged);
      return merged;
    }
  } catch {}
  return local;
}
export async function saveSettings(uidValue, settings) {
  await saveLocalSettings(settings);
  if (!uidValue) return;
  const { githubToken, apiKey, ...remote } = settings;
  await setDoc(settingsDoc(uidValue), { ...remote, updatedAt: nowIso() });
}
export async function listChats(uidValue) {
  const q = query(chatsCol(uidValue), orderBy('updatedAt', 'desc'), limit(200));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function createChat(uidValue, data) {
  const ref = await addDoc(chatsCol(uidValue), {
    title: data.title || 'Новый чат',
    model: data.model,
    effort: data.effort,
    projectId: data.projectId || null,
    temp: !!data.temp,
    mode: data.mode || 'chat',
    createdAt: nowIso(),
    updatedAt: nowIso()
  });
  return { id: ref.id, title: data.title || 'Новый чат', model: data.model, effort: data.effort, projectId: data.projectId || null, temp: !!data.temp, mode: data.mode || 'chat' };
}
export async function patchChat(uidValue, chatId, patch) {
  await updateDoc(chatDoc(uidValue, chatId), { ...patch, updatedAt: nowIso() });
}
export async function deleteChat(uidValue, chatId) {
  const msgs = await getDocs(messagesCol(uidValue, chatId));
  for (const m of msgs.docs) await deleteDoc(m.ref);
  await deleteDoc(chatDoc(uidValue, chatId));
}
export async function listMessages(uidValue, chatId) {
  const q = query(messagesCol(uidValue, chatId), orderBy('createdAt', 'asc'), limit(1000));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function addMessage(uidValue, chatId, message) {
  const ref = await addDoc(messagesCol(uidValue, chatId), { ...message, createdAt: nowIso() });
  await patchChat(uidValue, chatId, { updatedAt: nowIso() }).catch(() => {});
  return { id: ref.id, ...message };
}
export async function listProjects(uidValue) {
  const snap = await getDocs(query(projectsCol(uidValue), orderBy('createdAt', 'desc')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function createProject(uidValue, name, instructions) {
  const ref = await addDoc(projectsCol(uidValue), { name: name.slice(0, 120), instructions: (instructions || '').slice(0, 8000), createdAt: nowIso() });
  return { id: ref.id, name, instructions };
}
export async function deleteProject(uidValue, projectId) { await deleteDoc(projectDoc(uidValue, projectId)); }
export async function loadStudioState(uidValue) {
  try {
    const snap = await getDoc(studioDoc(uidValue));
    return snap.exists() ? snap.data() : { repo: '', branch: 'main', theme: 'dark', history: [] };
  } catch { return { repo: '', branch: 'main', theme: 'dark', history: [] }; }
}
export async function saveStudioState(uidValue, state) {
  try { await setDoc(studioDoc(uidValue), { ...state, updatedAt: nowIso() }, { merge: true }); } catch {}
}
export async function recordUsage(uidValue, usage, model, effort, chatId) {
  const total = Number(usage.prompt || 0) + Number(usage.completion || 0);
  const ref = usageDoc(uidValue, monthKey());
  const snap = await getDoc(ref).catch(() => null);
  const cur = snap?.exists() ? snap.data() : { total: 0, input: 0, output: 0, cached: 0, files: 0 };
  await setDoc(ref, {
    total: (cur.total || 0) + total,
    input: (cur.input || 0) + Number(usage.prompt || 0),
    output: (cur.output || 0) + Number(usage.completion || 0),
    cached: (cur.cached || 0) + Number(usage.cached || 0),
    files: cur.files || 0,
    updatedAt: nowIso()
  }, { merge: true }).catch(() => {});
  return total;
}
export async function loadUsage(uidValue) {
  const snap = await getDoc(usageDoc(uidValue, monthKey())).catch(() => null);
  return snap?.exists() ? snap.data() : { total: 0, input: 0, output: 0, cached: 0, files: 0 };
}
export async function updateProfile(uidValue, patch) {
  await updateDoc(userDoc(uidValue), { ...patch, updatedAt: nowIso() });
}
