import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('0114 Code is hidden globally, admin entry unaffected, workspace retained',()=>{
 const main=read('www/js/main.js'),studio=read('www/js/studio.js'),settings=read('www/js/settings-shell.js'),css=read('www/styles.css');
 assert.ok(main.includes("normalizePlan(snapshot.profile?.plan)==='admin'"));
 assert.ok(main.includes("$('#sideAdmin').classList.toggle('hidden',!enabled)"));
 assert.ok(!settings.includes("row(groups[2],'klee Code'"));
 assert.ok(studio.includes("session().profile?.plan!=='admin'"));
 assert.ok(css.includes('body:not(.admin-package) #studio'));
 assert.ok(studio.includes("getRecord(uid, 'studio', 'workspace')")||studio.includes("'studio', 'workspace'"));
});
