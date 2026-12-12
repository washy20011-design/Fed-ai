import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
const environment = await initializeTestEnvironment({ projectId: 'fed-ai-local-rules-test', firestore: {
  host: '127.0.0.1', port: 8082, rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')
} });
let checks = 0;
async function allowed(operation) { await assertSucceeds(operation); checks++; }
async function denied(operation) { await assertFails(operation); checks++; }
const profile = (email, role = 'user') => ({ email, name: 'Test', role, plan: 'basic', disabled: false, balance: 0, fileLimitBytes: 26214400 });
const usage = { windowUsed: 20, weekUsed: 100, windowStartedAt: 1000, windowResetAt: 43201000, weekStartedAt: 1000, weekResetAt: 604801000, updatedAt: 2000 };
try {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async context => {
    const seed = context.firestore();
    await setDoc(doc(seed, 'users/admin'), profile('admin@example.test', 'admin'));
    await setDoc(doc(seed, 'users/alice'), profile('alice@example.test'));
    await setDoc(doc(seed, 'users/bob'), profile('bob@example.test'));
    await setDoc(doc(seed, 'users/blocked'), { ...profile('blocked@example.test'), disabled: true });
  });
  const db = uid => environment.authenticatedContext(uid, { email: `${uid}@example.test` }).firestore();
  const alice = db('alice'), admin = db('admin'), bob = db('bob'), blocked = db('blocked');
  await allowed(setDoc(doc(alice, 'users/alice/usage/quota'), usage));
  await allowed(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowUsed: 21, weekUsed: 101, updatedAt: 2001 }));
  await allowed(getDoc(doc(alice, 'users/alice/usage/quota')));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { weekUsed: -1 }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowUsed: 0.5 }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowUsed: '30' }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowUsed: 9007199254740992 }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { bypassLimits: true }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { plan: 'pro' }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowResetAt: -1 }));
  await denied(updateDoc(doc(alice, 'users/alice/usage/quota'), { windowResetAt: 500 }));
  await denied(setDoc(doc(alice, 'users/alice/usage/invalid'), { windowUsed: 0 }));
  await denied(setDoc(doc(bob, 'users/alice/usage/quota'), usage));
  await denied(getDoc(doc(bob, 'users/alice/usage/quota')));
  await denied(deleteDoc(doc(alice, 'users/alice/usage/quota')));
  await denied(setDoc(doc(blocked, 'users/blocked/usage/quota'), usage));
  await allowed(setDoc(doc(admin, 'users/alice/usage/quota'), { arbitraryAdminReset: true }));
  await allowed(setDoc(doc(admin, 'users/alice/usage/quota'), usage));
  await allowed(getDoc(doc(admin, 'users/alice/usage/quota')));
  await allowed(deleteDoc(doc(admin, 'users/alice/usage/quota')));
  await allowed(setDoc(doc(admin, 'systemConfig/api_gateway'), { baseUrl: 'https://example.test/v1', keys: ['synthetic-shared-key'] }));
  await allowed(getDoc(doc(alice, 'systemConfig/api_gateway')));
  await denied(setDoc(doc(alice, 'systemConfig/api_gateway'), { keys: [] }));
  await denied(getDoc(doc(blocked, 'systemConfig/api_gateway')));
  await denied(getDoc(doc(environment.unauthenticatedContext().firestore(), 'systemConfig/api_gateway')));
  await allowed(updateDoc(doc(admin, 'users/alice'), { plan: 'lite' }));
  await denied(updateDoc(doc(alice, 'users/alice'), { plan: 'pro' }));
  await allowed(updateDoc(doc(admin, 'users/alice'), { plan: 'basic' }));
  await setDoc(doc(admin, 'promoCodes/LITE_TEST'), { enabled: true, type: 'plan', plan: 'lite', uses: 0, maxUses: 10 });
  const batch = writeBatch(alice);
  batch.update(doc(alice, 'promoCodes/LITE_TEST'), { uses: 1 });
  batch.set(doc(alice, 'users/alice/redemptions/LITE_TEST'), { code: 'LITE_TEST', uid: 'alice', createdAt: 'test' });
  batch.update(doc(alice, 'users/alice'), { plan: 'lite', lastPromoCode: 'LITE_TEST', updatedAt: 'test' });
  await allowed(batch.commit());
  console.log(`Part 1 Firestore: ${checks} gateway/lite/usage authorization checks passed.`);
} finally { await environment.cleanup(); }
