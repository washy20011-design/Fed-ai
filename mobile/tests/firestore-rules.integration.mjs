import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';
import { readFileSync } from 'node:fs';

const environment = await initializeTestEnvironment({
  projectId: 'fed-ai-local-rules-test',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') }
});
let checks = 0;
async function allowed(operation) { await assertSucceeds(operation); checks++; }
async function denied(operation) { await assertFails(operation); checks++; }
function profile(email, role = 'user') {
  return { email, name: 'Test', role, plan: 'basic', disabled: false, balance: 0, fileLimitBytes: role === 'admin' ? 1073741824 : 26214400 };
}
try {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'users/admin'), profile('admin@example.test', 'admin'));
    await setDoc(doc(db, 'users/alice'), profile('alice@example.test'));
    await setDoc(doc(db, 'users/blocked'), { ...profile('blocked@example.test'), disabled: true });
    await setDoc(doc(db, 'users/alice/vault/secrets'), {
      version: 2, kdf: 'PBKDF2-SHA256', iterations: 310000, cipher: 'AES-256-GCM',
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==', iv: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAA'
    });
  });
  const alice = environment.authenticatedContext('alice', { email: 'alice@example.test' }).firestore();
  const bob = environment.authenticatedContext('bob', { email: 'bob@example.test' }).firestore();
  const admin = environment.authenticatedContext('admin', { email: 'admin@example.test' }).firestore();
  const blocked = environment.authenticatedContext('blocked').firestore();
  const anonymous = environment.unauthenticatedContext().firestore();
  await allowed(setDoc(doc(bob, 'users/bob'), profile('bob@example.test')));
  await denied(setDoc(doc(bob, 'users/other'), profile('bob@example.test')));
  await denied(updateDoc(doc(alice, 'users/alice'), { role: 'admin' }));
  await denied(updateDoc(doc(alice, 'users/alice'), { plan: 'ultra', balance: 1000 }));
  await allowed(updateDoc(doc(alice, 'users/alice'), { name: 'Changed' }));
  await allowed(updateDoc(doc(admin, 'users/alice'), { plan: 'pro' }));
  await allowed(setDoc(doc(alice, 'users/alice/chats/private'), { title: 'Private' }));
  await denied(getDoc(doc(bob, 'users/alice/chats/private')));
  await denied(getDoc(doc(admin, 'users/alice/chats/private')));
  await denied(getDoc(doc(anonymous, 'users/alice/chats/private')));
  await denied(setDoc(doc(blocked, 'users/blocked/chats/test'), { title: 'Blocked' }));
  await denied(getDoc(doc(admin, 'users/alice/vault/secrets')));
  await allowed(getDoc(doc(alice, 'users/alice/vault/secrets')));
  await denied(setDoc(doc(alice, 'users/alice/vault/plaintext'), { entries: [{ key: 'plain' }] }));
  await denied(setDoc(doc(alice, 'users/alice/settings/preferences'), { apiKey: 'plain' }));
  await allowed(setDoc(doc(alice, 'users/alice/settings/preferences'), { theme: 'dark', model: 'custom' }));
  await allowed(setDoc(doc(alice, 'users/alice/vault/valid'), {
    version: 2, kdf: 'PBKDF2-SHA256', iterations: 310000, cipher: 'AES-256-GCM',
    salt: 'AAAAAAAAAAAAAAAAAAAAAA==', iv: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAAA'
  }));
  await allowed(setDoc(doc(alice, 'users/alice/files/big'), { name: 'big', size: 26214401 }));
  await denied(setDoc(doc(alice, 'users/alice/files/too-large'), { name: 'big', size: 1073741825 }));
  await denied(updateDoc(doc(alice, 'users/alice'), { isAdmin: true }));
  await allowed(setDoc(doc(alice, 'users/alice/files/small'), { name: 'small', size: 26214400 }));
  await allowed(setDoc(doc(admin, 'users/admin/files/admin-limit'), { name: 'admin', size: 1073741824 }));
  await denied(setDoc(doc(admin, 'users/admin/files/too-large'), { name: 'admin', size: 1073741825 }));
  await denied(setDoc(doc(alice, 'users/alice/files/binary'), { name: 'small', size: 1, data_url: 'data:x' }));
  await denied(setDoc(doc(alice, 'users/alice/usage/test'), { tokens: -100 }));
  await allowed(setDoc(doc(admin, 'systemModels/test'), { enabled: true }));
  await denied(setDoc(doc(alice, 'systemModels/test'), { enabled: false }));
  await allowed(setDoc(doc(admin, 'products/test'), { name: 'Pro' }));
  await allowed(setDoc(doc(bob, 'paymentRequests/pending'), { uid: 'bob', productId: 'test', status: 'pending' }));
  await denied(setDoc(doc(bob, 'paymentRequests/forged'), { uid: 'bob', productId: 'test', status: 'approved' }));
  await allowed(setDoc(doc(admin, 'adminAudit/action'), { actor: 'admin', action: 'test', target: 'test' }));
  await denied(updateDoc(doc(admin, 'adminAudit/action'), { action: 'rewrite' }));
  await denied(deleteDoc(doc(admin, 'adminAudit/action')));
  await denied(setDoc(doc(alice, 'unknown/test'), { any: true }));
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'promoCodes/CREDIT'), { type: 'credit', credit: 50, uses: 0, maxUses: 1, enabled: true });
    await setDoc(doc(db, 'promoCodes/PLAN'), { type: 'plan', plan: 'pro', uses: 0, maxUses: 5, enabled: true });
    await setDoc(doc(db, 'promoCodes/DISCOUNT'), { type: 'discount', percent: 25, uses: 0, maxUses: 5, enabled: true });
    await setDoc(doc(db, 'promoCodes/EXPIRED'), { type: 'credit', credit: 999, uses: 0, maxUses: 5, enabled: true, expiresAtMs: 1 });
  });
  function redeem(db, code, update, uses = 1) {
    const batch = writeBatch(db);
    batch.update(doc(db, 'promoCodes', code), { uses });
    batch.set(doc(db, 'users/alice/redemptions', code), { code, uid: 'alice', createdAt: 'test' });
    batch.update(doc(db, 'users/alice'), { ...update, lastPromoCode: code, updatedAt: 'test' });
    return batch.commit();
  }
  await allowed(redeem(alice, 'CREDIT', { balance: 50 }));
  await denied(redeem(alice, 'CREDIT', { balance: 100 }, 2));
  await denied(updateDoc(doc(alice, 'users/alice'), { balance: 999 }));
  await denied(redeem(alice, 'EXPIRED', { balance: 1049 }));
  await denied(redeem(alice, 'PLAN', { plan: 'ultra' }));
  await allowed(redeem(alice, 'PLAN', { plan: 'pro' }));
  await allowed(redeem(alice, 'DISCOUNT', { discountPercent: 25 }));
  await denied(updateDoc(doc(alice, 'users/alice'), { discountPercent: 100 }));
  await allowed(updateDoc(doc(admin, 'users/bob'), { fileLimitBytes: 1024 }));
  await denied(setDoc(doc(bob, 'users/bob/files/custom-too-large'), { name: 'x', size: 1025 }));
  await allowed(setDoc(doc(bob, 'users/bob/files/custom-small'), { name: 'x', size: 1024 }));
  console.log(`Firestore emulator: ${checks} authorization checks passed.`);
} finally {
  await environment.cleanup();
}
