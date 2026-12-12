import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('native shell forbids backup/cleartext and release WebView debugging', () => {
  const manifest = source('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:allowBackup="false"/); assert.match(manifest, /android:usesCleartextTraffic="false"/); assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.match(source('android/app/src/main/java/ai/fed/mobile/MainActivity.java'), /FLAG_DEBUGGABLE/);
  assert.equal(JSON.parse(source('capacitor.config.json')).android.webContentsDebuggingEnabled, false);
});
test('native untrusted artifacts have no Capacitor bridge and cannot load network/files', () => {
  const activity = source('android/app/src/main/java/ai/fed/mobile/ArtifactActivity.java');
  assert.match(activity, /extends Activity/); assert.doesNotMatch(activity, /extends BridgeActivity/);
  assert.match(activity, /setBlockNetworkLoads\(true\)/); assert.match(activity, /setAllowFileAccess\(false\)/);
  assert.doesNotMatch(activity.replace(/\/\/[^\n]*/g, ''), /addJavascriptInterface\s*\(/);
  assert.match(source('android/app/src/main/AndroidManifest.xml'), /ArtifactActivity" android:exported="false"/);
});
test('source markup/CSS preserved; original inline Flask and Cloudflare scripts removed', () => {
  const html = source('www/index.html');
  assert.doesNotMatch(html, /__CF\$|<script>\s*"use strict"/); assert.match(html, /interactive-widget=resizes-content/);
  assert.match(html, /sandbox="allow-scripts"/); assert.doesNotMatch(html, /allow-same-origin/);
  assert.match(source('www/js/main.js'), /mountAdmin/);
});
