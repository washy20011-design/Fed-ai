import test from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ADMIN_EMAILS, ADMIN_ENTRY_CODE, isOwnerAdminEmail, isValidAdminCode, getMainModels, getOtherModels } from '../www/js/config.js';
test('owner email helper accepts normalized owner email, not lookalikes or invalid input', () => {
 assert.deepEqual(OWNER_ADMIN_EMAILS, ['washy20011@gmail.com']);
 for (const email of ['washy20011@gmail.com', ' WASHY20011@gmail.com ']) assert.equal(isOwnerAdminEmail(email), true);
 for (const email of ['washy20011+tag@gmail.com', 'washy20011@gmail.com.evil.test', 'other@example.test', null, undefined, {}, 0]) assert.equal(isOwnerAdminEmail(email), false);
});
test('entry code is case sensitive, trims whitespace and rejects non-string input', () => {
 assert.equal(ADMIN_ENTRY_CODE, 'WA');
 for (const code of ['WA', ' WA ', '\nWA\t']) assert.equal(isValidAdminCode(code), true);
 for (const code of ['wa', 'Wa', '', 'W A', 'WA123', 'WА', null, undefined, {}, 0]) assert.equal(isValidAdminCode(code), false);
});
test('Pro activation preserves fixed catalogue: four primary plus eighty-two unlocked models', () => {
 assert.equal(getMainModels('pro').length, 4); const remaining = getOtherModels('ultra'); assert.equal(remaining.length, 32); assert.equal(remaining.some(model => model.locked), false);
});
