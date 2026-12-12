import 'fake-indexeddb/auto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { encryptVault, decryptVault, validateEnvelope, SecretVault } from '../www/js/vault.js';
import { readVaultEnvelope, closeDatabase } from '../www/js/db.js';
after(closeDatabase);
const password = 'correct horse battery staple';
const data = { version: 1, keys: [{ id: 'a', key: 'super-private-test' }], githubToken: 'github-private-test' };

test('AES-GCM roundtrip uses random salt/IV and never stores plaintext secrets', async () => {
  const a = await encryptVault('alice', data, password), b = await encryptVault('alice', data, password);
  assert.notEqual(a.salt, b.salt); assert.notEqual(a.iv, b.iv);
  assert.equal(a.iterations, 310000);
  assert.ok(!JSON.stringify(a).includes(data.keys[0].key));
  assert.ok(!JSON.stringify(a).includes(data.githubToken));
  assert.deepEqual(await decryptVault('alice', a, password), data);
  await assert.rejects(decryptVault('bob', a, password));
  await assert.rejects(decryptVault('alice', a, 'incorrect-password'));
  const tampered = { ...a, ciphertext: (a.ciphertext[0] === 'A' ? 'B' : 'A') + a.ciphertext.slice(1) };
  await assert.rejects(decryptVault('alice', tampered, password));
});
test('weak passwords and hostile container parameters fail before expensive decryption', async () => {
  await assert.rejects(encryptVault('alice', data, '1234'));
  assert.throws(() => validateEnvelope({ version: 2, iterations: 999999999 }));
  assert.throws(() => validateEnvelope({ version: 1, entries: data.keys }));
  await assert.rejects(encryptVault('alice', { version: 1, keys: [{ id: 'a', key: 'x' }, { id: 'a', key: 'y' }] }, password));
});
test('vault survives lock/reopen, masks all persistence, serializes updates', async () => {
  const vault = new SecretVault('persist');
  await vault.create(password);
  await Promise.all([
    vault.update(value => { value.keys.push({ id: 'a', key: 'private-a' }); }),
    vault.update(value => { value.keys.push({ id: 'b', key: 'private-b' }); })
  ]);
  assert.equal(vault.read().keys.length, 2);
  const stored = await readVaultEnvelope('persist');
  assert.ok(!JSON.stringify(stored).includes('private-a'));
  vault.lock();
  assert.throws(() => vault.read(), /разблокируйте/);
  await assert.rejects(vault.unlock('wrong-password'));
  assert.equal(vault.unlocked, false);
  await vault.unlock(password);
  assert.equal(vault.read().keys[1].id, 'b');
  await assert.rejects(vault.create(password));
  vault.lock();
});
test('stale parallel vault cannot overwrite newer ciphertext', async () => {
  const first = new SecretVault('parallel'), second = new SecretVault('parallel');
  await first.create(password); await second.unlock(password);
  await first.update(value => { value.githubToken = 'newer-token'; });
  await assert.rejects(second.update(value => { value.githubToken = 'stale-token'; }), /другом окне/);
  second.lock(); await second.unlock(password);
  assert.equal(second.read().githubToken, 'newer-token');
  first.lock(); second.lock();
});
test('import requires confirmation and password rotation invalidates previous password', async () => {
  const vault = new SecretVault('import');
  await vault.create(password);
  const envelope = await vault.exportEncrypted();
  await assert.rejects(vault.importEncrypted(envelope, password));
  await vault.importEncrypted(envelope, password, { replace: true });
  await vault.changePassword('new correct master password');
  vault.lock();
  await assert.rejects(vault.unlock(password));
  await vault.unlock('new correct master password');
  vault.lock();
});
test('lock invalidates pending unlock and update work', async () => {
  const vault = new SecretVault('cancel');
  await vault.create(password);
  const unlock = vault.unlock(password);
  vault.lock();
  await assert.rejects(unlock, /блокировкой/);
  assert.equal(vault.unlocked, false);
});
