import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GitHubClient} from '../www/js/github.js';
import {normalizeGitHubToken,normalizeGitHubFields} from '../www/js/github-fields.js';
import {saveGitHubConnection,readGitHubConnection} from '../www/js/store.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
test('PAT accepts every nonempty prefix and length and removes paste whitespace/invisible marks',()=>{
 for(const prefix of ['ghp_','github_pat_','gho_','custom_'])assert.equal(normalizeGitHubToken(' \n'+prefix+'a\t b\u200B\uFEFF\r\n'),prefix+'ab');
 assert.equal(normalizeGitHubToken('x'.repeat(5000)).length,5000);assert.throws(()=>normalizeGitHubToken(' \u200B\n'),/Введите GitHub PAT/);
});
test('URL repository and branch normalization without accepting credential-bearing or unrelated URLs',()=>{
 for(const repository of [' owner/repo ',' https://github.com/owner/repo.git ','https://github.com/owner/repo/'])assert.deepEqual(normalizeGitHubFields({token:' ghp_ x ',repository,branch:' master '}),{token:'ghp_x',repository:'owner/repo',branch:'master'});
 for(const repository of ['https://evil.test/o/r','https://github.com@evil.test/o/r','https://github.com/o/r/tree/main'])assert.throws(()=>normalizeGitHubFields({token:'x',repository}));
});
test('storage uses the same relaxed normalization and retains existing record format',()=>{
 const previous=globalThis.localStorage,records=new Map();globalThis.localStorage={setItem:(k,v)=>records.set(k,v),getItem:k=>records.get(k)};
 try{saveGitHubConnection('normalization',{token:' github_pat_\n x\u200B ',repository:'https://github.com/owner/repo.git',branch:' master '});assert.equal(readGitHubConnection('normalization').token,'github_pat_x');assert.equal(readGitHubConnection('normalization').branch,'master');}finally{globalThis.localStorage=previous;}
});
test('connection checks user then repository and falls back only on missing branch',async()=>{
 const calls=[];const client=new GitHubClient({uid:'normalize',authorize:()=>{},fetchImpl:async(url,options)=>{const path=new URL(url).pathname;calls.push(path);assert.equal(options.headers.Authorization,'Bearer ghp_x');assert.equal(options.headers.Accept,'application/vnd.github+json');assert.equal(options.headers['X-GitHub-Api-Version'],'2022-11-28');if(path==='/user')return json({login:'tester'});if(path.endsWith('/branches/main'))return json({message:'Branch not found'},404);if(path.endsWith('/branches/master'))return json({name:'master'});return json({default_branch:'master'});}});
 try{const result=await client.verifyConnection({token:' ghp_ x ',repository:'https://github.com/owner/repo.git',branch:' main '});assert.equal(result.branch,'master');assert.deepEqual(calls,['/user','/repos/owner/repo','/repos/owner/repo/branches/main','/repos/owner/repo/branches/master']);}finally{client.dispose();}
});
test('empty branch uses default without guessing main and forbidden branch never falls back',async()=>{
 for(const forbidden of [false,true]){const paths=[];const client=new GitHubClient({uid:'branches',authorize:()=>{},fetchImpl:async url=>{const path=new URL(url).pathname;paths.push(path);if(path.endsWith('/branches/private'))return json({message:'Resource not accessible by personal access token'},403);return json({default_branch:'release'});}});
 try{if(forbidden)await assert.rejects(client.resolveRepository('o/r','private',{token:'x'}),e=>e.status===403&&e.message.includes('Resource not accessible by personal access token'));else assert.equal((await client.resolveRepository('o/r','',{token:'x'})).branch,'release');assert.equal(paths.length,2);}finally{client.dispose();}}
});
test('API message and HTTP status surfaced for 401 403 404 and token echoes redacted',async()=>{
 for(const status of [401,403,404]){const client=new GitHubClient({uid:'errors',authorize:()=>{},fetchImpl:async()=>json({message:'Exact GitHub diagnostic'},status)});try{await assert.rejects(client.user({token:'secret'}),e=>e.status===status&&e.message===`GitHub: HTTP ${status} — Exact GitHub diagnostic`);}finally{client.dispose();}}
 const client=new GitHubClient({uid:'redact',authorize:()=>{},fetchImpl:async()=>json({message:'Bad secret'},401)});try{await assert.rejects(client.user({token:'secret'}),e=>!e.message.includes('secret')&&e.message.includes('[REDACTED]'));}finally{client.dispose();}
});
