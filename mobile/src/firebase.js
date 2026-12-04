import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updateProfile } from 'firebase/auth';
import {
  initializeFirestore, getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  addDoc, query, where, orderBy, limit, serverTimestamp, persistentLocalCache, persistentSingleTabManager
} from 'firebase/firestore';
import { firebaseConfig } from './config.js';

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
let db;
try {
  db = initializeFirestore(firebaseApp, {
    experimentalForceLongPolling: true,
    useFetchStreams: false,
    localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() })
  });
} catch (e) {
  db = getFirestore(firebaseApp);
}
export const firestore = db;
export { onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updateProfile };
export { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, query, where, orderBy, limit, serverTimestamp };

export function userDoc(uid) { return doc(firestore, 'users', uid); }
export function settingsDoc(uid) { return doc(firestore, 'users', uid, 'settings', 'app'); }
export function chatsCol(uid) { return collection(firestore, 'users', uid, 'chats'); }
export function chatDoc(uid, chatId) { return doc(firestore, 'users', uid, 'chats', chatId); }
export function messagesCol(uid, chatId) { return collection(firestore, 'users', uid, 'chats', chatId, 'messages'); }
export function projectsCol(uid) { return collection(firestore, 'users', uid, 'projects'); }
export function projectDoc(uid, projectId) { return doc(firestore, 'users', uid, 'projects', projectId); }
export function studioDoc(uid) { return doc(firestore, 'users', uid, 'studio', 'state'); }
export function usageDoc(uid, month) { return doc(firestore, 'users', uid, 'usage', month); }

export async function ensureProfile(user, name) {
  const ref = userDoc(user.uid);
  let snap;
  try { snap = await getDoc(ref); } catch (error) {
    if (!['unavailable','deadline-exceeded'].includes(error.code)) throw error;
    return {id:user.uid,email:user.email||'',name:name||user.displayName||'Друг',offline:true};
  }
  const now = new Date().toISOString();
  const isOwner = (user.email || '').toLowerCase() === 'washy20011@gmail.com';
  if (!snap.exists()) {
    await setDoc(ref, {
      email: user.email || '',
      name: name || (user.email || '').split('@')[0] || 'Друг',
      plan: 'basic',
      createdAt: now,
      updatedAt: now
    });
  } else {
    const patch = { updatedAt: now };

    if (name) patch.name = name;
    await updateDoc(ref, patch).catch(() => {});
  }
  const fresh = await getDoc(ref);
  return { id: user.uid, ...fresh.data() };
}
