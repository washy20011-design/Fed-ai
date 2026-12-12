import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewportMetrics, createBackDispatcher } from '../www/js/android.js';

test('viewport supports adjustResize and overlay keyboard without double offset', () => {
  assert.deepEqual(viewportMetrics({ innerHeight: 844, visualHeight: 520 }), { height: 520, keyboardInset: 324 });
  assert.deepEqual(viewportMetrics({ innerHeight: 520, visualHeight: 520 }), { height: 520, keyboardInset: 0 });
  assert.deepEqual(viewportMetrics({ innerHeight: 844, visualHeight: 520, visualTop: 24 }), { height: 520, keyboardInset: 300 });
  assert.deepEqual(viewportMetrics({ innerHeight: 844 }), { height: 844, keyboardInset: 0 });
});
test('back dispatcher gives nested UI priority and closes only one layer', async () => {
  const dispatcher = createBackDispatcher(), calls = [];
  dispatcher.register(() => { calls.push('drawer'); return true; }, 10);
  const remove = dispatcher.register(() => { calls.push('sheet'); return true; }, 100);
  assert.equal(await dispatcher.dispatch(), true);
  assert.deepEqual(calls, ['sheet']);
  remove(); await dispatcher.dispatch();
  assert.deepEqual(calls, ['sheet', 'drawer']);
});
test('same priority uses newest handler; false falls through to lower layer', async () => {
  const dispatcher = createBackDispatcher(), calls = [];
  dispatcher.register(() => { calls.push('old'); return true; });
  dispatcher.register(() => { calls.push('new'); return false; });
  await dispatcher.dispatch();
  assert.deepEqual(calls, ['new', 'old']);
  dispatcher.clear();
  assert.equal(await dispatcher.dispatch(), false);
});
test('repeated back while a transition is pending is consumed', async () => {
  const dispatcher = createBackDispatcher();
  let release, calls = 0;
  dispatcher.register(() => { calls++; return new Promise(resolve => { release = resolve; }); });
  const first = dispatcher.dispatch();
  assert.equal(await dispatcher.dispatch(), true);
  assert.equal(calls, 1);
  release(true); assert.equal(await first, true);
});
test('handler error does not permanently lock dispatcher', async () => {
  const dispatcher = createBackDispatcher();
  const remove = dispatcher.register(() => { throw Error('test'); });
  await assert.rejects(dispatcher.dispatch());
  remove(); assert.equal(await dispatcher.dispatch(), false);
});
