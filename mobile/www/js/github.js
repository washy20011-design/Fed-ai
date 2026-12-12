import { normalizeGitHubToken, normalizeGitHubRepository } from './github-fields.js';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { readGitHubConnection, saveGitHubConnection, clearGitHubConnection } from './store.js';

// Direct GitHub REST transport: no proxy, connector, external script or token in URLs.
export const GITHUB_API_ORIGIN = 'https://api.github.com';
const GH_MAX_FILE_BYTES = 1024 * 1024;
function ghSegment(value, label = 'ID') {
  if (typeof value !== 'string' || !value || value.length > 250 || /[\u0000-\u001f]/.test(value) || ['.', '..'].includes(value)) throw new Error('Некорректный GitHub ' + label);
  return encodeURIComponent(value);
}
function ghRepo(owner, repo) { return '/repos/' + ghSegment(owner, 'owner') + '/' + ghSegment(repo, 'repo'); }
function ghPath(path) {
  if (typeof path !== 'string' || path.length > 4096 || path.startsWith('/') || path.includes('\\')) throw new Error('Некорректный путь GitHub');
  return path.split('/').map(part => ghSegment(part, 'path')).join('/');
}
const ghToken = normalizeGitHubToken;
function ghEncode(text) {
  const bytes = new TextEncoder().encode(text); if (bytes.length > GH_MAX_FILE_BYTES) throw new Error('Файл больше 1 МиБ');
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
function ghDecode(content) {
  if (typeof content !== 'string' || content.length > GH_MAX_FILE_BYTES * 1.5) throw new Error('Файл GitHub слишком велик');
  let binary; try { binary = atob(content.replace(/\s/g, '')); } catch { throw new Error('Некорректный base64 GitHub'); }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (bytes.length > GH_MAX_FILE_BYTES || bytes.includes(0)) throw new Error('Двоичный или слишком большой файл GitHub');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('Файл не в UTF-8'); }
}
export class GitHubAPIError extends Error {
  constructor(status, { retryAt = 0, message = '' } = {}) {
    super('GitHub: HTTP '+status+(message?' — '+message:''));
    this.name = 'GitHubAPIError'; this.status = status; this.retryAt = retryAt;
  }
}
export async function githubFetch(url, options = {}) {
  if (new URL(url).origin !== GITHUB_API_ORIGIN) throw new Error('Недопустимый GitHub origin');
  const cap = globalThis.window?.Capacitor ?? globalThis.Capacitor;
  const native = cap?.isNativePlatform?.() || Capacitor.isNativePlatform();
  if (!native) return globalThis.fetch(url, options);
  const plugin = cap?.Plugins?.CapacitorHttp || CapacitorHttp;
  if (!plugin?.request) throw new Error('Нативный GitHub HTTP недоступен');
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new DOMException('Запрос остановлен; нативная запись могла завершиться', 'AbortError'));
    options.signal?.addEventListener('abort', abort, { once:true });
  });
  try {
    const result = await Promise.race([plugin.request({ url, method:options.method || 'GET', headers:{...options.headers,'User-Agent':'klee-Android-GitHub'}, ...(options.body ? { data:JSON.parse(options.body) } : {}), responseType:'text', connectTimeout:25000, readTimeout:30000, disableRedirects:true }), cancelled]);
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!Number.isInteger(result.status) || result.status < 200 || result.status > 599) throw new Error('Неверный HTTP статус GitHub');
    const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data ?? null);
    if (text.length > 16 * 1024 ** 2) throw new Error('Ответ GitHub слишком велик');
    return new Response([204,205,304].includes(result.status) ? null : text, { status:result.status, headers:result.headers });
  } finally { options.signal?.removeEventListener('abort', abort); }
}

export class GitHubClient {
  #uid; #direct; #vault; #authorize; #fetch; #closed = false; #controllers = new Set(); #unwatch;
  constructor({ uid, vault, authorize, fetchImpl = githubFetch, direct = !vault } = {}) {
    if (!uid || (!direct && vault?.uid !== uid) || typeof authorize !== 'function' || typeof fetchImpl !== 'function') throw new Error('Нужны UID, его сейф и проверка сеанса');
    this.#uid = uid; this.#direct = direct; this.#vault = vault; this.#authorize = authorize; this.#fetch = fetchImpl;
    if (!direct) this.#unwatch = vault.onLock(() => this.abort());
  }
  async #access() {
    if (this.#closed) throw new Error('GitHub-клиент закрыт');
    await this.#authorize(this.#uid);
    if (this.#closed || (!this.#direct && !this.#vault.unlocked)) throw new Error('Разблокируйте сейф для GitHub');
  }
  async #request(path, { method = 'GET', body, signal, token, timeoutMs = 30000 } = {}) {
    await this.#access();
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('#')) throw new Error('Недопустимый путь GitHub API');
    const url = new URL(path, GITHUB_API_ORIGIN);
    if (url.origin !== GITHUB_API_ORIGIN) throw new Error('Недопустимый GitHub origin');
    const pat = ghToken(token ?? (this.#direct ? readGitHubConnection(this.#uid).token : this.#vault.read().githubToken));
    const controller = new AbortController(); this.#controllers.add(controller);
    const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      if (signal?.aborted) abort();
      const response = await this.#fetch(url.href, { method, headers: { Accept:'application/vnd.github+json', Authorization:'Bearer ' + pat, 'X-GitHub-Api-Version':'2022-11-28', ...(body ? { 'Content-Type':'application/json' } : {}) }, ...(body ? { body:JSON.stringify(body) } : {}), credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal });
      await this.#access();
      if (response.status === 204) return null;
      const reader = response.body.getReader(); let bytes = 0, text = ''; const decoder = new TextDecoder();
      try { while (true) { const item = await reader.read(); if (item.done) break; bytes += item.value.length; if (bytes > 16 * 1024 ** 2) throw new Error('Ответ GitHub больше 16 МиБ'); text += decoder.decode(item.value, { stream:true }); } text += decoder.decode(); }
      finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      await this.#access();
      if(!response.ok){
        let message='';try{const data=JSON.parse(text);if(typeof data?.message==='string')message=data.message;}catch{}
        // Keep API diagnostics, but never echo credentials even if a server includes them.
        if(message)message=message.split(pat).join('[REDACTED]');
        const reset=Number(response.headers.get('x-ratelimit-reset'))*1000,after=Number(response.headers.get('retry-after'))*1000+Date.now();
        throw new GitHubAPIError(response.status,{message,retryAt:Math.max(Number.isFinite(reset)?reset:0,Number.isFinite(after)&&response.headers.has('retry-after')?after:0)});
      }
      return JSON.parse(text);
    } catch (error) {
      if (error instanceof GitHubAPIError || error.name === 'AbortError') throw error;
      // Never surface an arbitrary transport error that could include Authorization.
      throw new Error('GitHub: запрос не завершён или ответ некорректен. Запись автоматически не повторяется.');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.#controllers.delete(controller); }
  }
  async connect(token, options = {}) {
    const clean = ghToken(token), user = await this.#request('/user', { ...options, token:clean });
    if (typeof user?.login !== 'string' || !user.login) throw new Error('GitHub не вернул пользователя');
    await this.#access();
    if (this.#direct) saveGitHubConnection(this.#uid, { ...readGitHubConnection(this.#uid), token:clean });
    else await this.#vault.update(data => { data.githubToken = clean; });
    return { login:user.login, id:user.id, name:user.name || '' };
  }
  async disconnect() { this.abort(); await this.#access(); if (this.#direct) clearGitHubConnection(this.#uid); else await this.#vault.update(data => { delete data.githubToken; }); }
  async user(options) { const user = await this.#request('/user', options); return { login:user.login, id:user.id, name:user.name || '' }; }
  async #pages(path, options) {
    const all = [];
    for (let page = 1; page <= 100; page++) {
      const rows = await this.#request(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page, options);
      if (!Array.isArray(rows)) throw new Error('Некорректный список GitHub'); all.push(...rows);
      if (rows.length < 100) return all;
    }
    throw new Error('GitHub: список слишком большой; сузьте выбор');
  }
  listRepositories(options) { return this.#pages('/user/repos?sort=updated&affiliation=owner,collaborator,organization_member', options); }
  createRepository({ name, description = '', private: isPrivate = true, autoInit = true } = {}, options = {}) {
    if (typeof name !== 'string' || !/^[\w.-]{1,100}$/.test(name) || ['.','..'].includes(name) || typeof description !== 'string' || description.length > 350 || typeof isPrivate !== 'boolean' || typeof autoInit !== 'boolean') throw new Error('Некорректные параметры репозитория');
    return this.#request('/user/repos', { ...options, method:'POST', body:{ name, description, private:isPrivate, auto_init:autoInit } });
  }
  repository(owner, repo, options) { return this.#request(ghRepo(owner, repo), options); }
  async resolveRepository(repository, branch, options={}) {
    const target=normalizeGitHubRepository(repository),[owner,repo]=target.split('/');
    let metadata;
    try{metadata=await this.repository(owner,repo,options);}catch(error){
      if(error.status===404)throw new GitHubAPIError(404,{message:'Репозиторий не найден или скрыт для этого PAT. Проверьте owner/repo, выбранный репозиторий в fine-grained PAT, одобрение организации и SSO. Успешный /user не подтверждает доступ к репозиторию.'});
      throw error;
    }
    let ref=String(branch??'').trim()||String(metadata.default_branch||'').trim()||'main';
    try{await this.getBranch(owner,repo,ref,options);}catch(error){
      if(![404,409].includes(error.status))throw error;
      const fallback=String(metadata.default_branch||'').trim();
      if(fallback&&fallback!==ref){try{await this.getBranch(owner,repo,fallback,options);return {repository:target,branch:fallback};}catch(next){if(![404,409].includes(next.status))throw next;}}
      // Metadata size=0 is not proof of an empty repo: confirm an empty branch list.
      let branches;try{branches=await this.listBranches(owner,repo,options);}catch(next){
        if(next.status===404)throw new GitHubAPIError(404,{message:'Репозиторий доступен, но чтение веток запрещено или недоступно. Для PAT проверьте Contents: Read, доступ к репозиторию и SSO.'});throw next;
      }
      if(!branches.length)return {repository:target,branch:fallback||ref,empty:true};
      throw new GitHubAPIError(404,{message:'Ветка не найдена. Выберите существующую ветку или оставьте поле пустым для default_branch. Репозиторий существует; проверьте также Contents: Read у PAT.'});
    }
    return {repository:target,branch:ref};
  }
  async verifyConnection({token,repository,branch},options={}) {
    const clean=ghToken(token),user=await this.user({...options,token:clean});
    if(!user?.login)throw new Error('GitHub не вернул пользователя');
    const resolved=await this.resolveRepository(repository,branch,{...options,token:clean});
    return {...resolved,token:clean,login:user.login};
  }
  listBranches(owner, repo, options) { return this.#pages(ghRepo(owner, repo) + '/branches', options); }
  getBranch(owner, repo, branch, options) { return this.#request(ghRepo(owner, repo) + '/branches/' + ghSegment(branch, 'branch'), options); }
  async pullTree(owner, repo, branch, { signal, maxFiles = 500, maxBytes = 10 * 1024 ** 2 } = {}) {
    if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 2000 || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 25 * 1024 ** 2) throw new Error('Некорректные ограничения pull');
    const base = ghRepo(owner, repo);let head;
    try{head=await this.getBranch(owner,repo,branch,{signal});}catch(error){if(![404,409].includes(error.status))throw error;const resolved=await this.resolveRepository(owner+'/'+repo,branch,{signal});if(resolved.empty)return {owner,repo,branch:resolved.branch,headSha:null,treeSha:null,files:[],skipped:[],empty:true};head=await this.getBranch(owner,repo,resolved.branch,{signal});branch=resolved.branch;}
    const treeSha = head?.commit?.commit?.tree?.sha;
    if (!/^[a-f0-9]{40,64}$/.test(treeSha || '')) throw new Error('GitHub не вернул SHA дерева');
    const tree = await this.#request(base + '/git/trees/' + treeSha + '?recursive=1', { signal });
    if (tree.truncated || !Array.isArray(tree.tree)) throw new Error('Дерево GitHub усечено; частичный pull отменён');
    const blobs = tree.tree.filter(row => row.type === 'blob' && row.mode !== '120000');
    if (blobs.length > maxFiles) throw new Error('Слишком много файлов для pull');
    const files = [], skipped = []; let bytes = 0;
    for (const row of blobs) {
      ghPath(row.path);
      if (!/^[a-f0-9]{40,64}$/.test(row.sha || '')) throw new Error('Некорректный SHA файла');
      if (row.size > GH_MAX_FILE_BYTES) { skipped.push({ path:row.path, reason:'size' }); continue; }
      const blob = await this.#request(base + '/git/blobs/' + row.sha, { signal });
      if (blob.encoding !== 'base64') throw new Error('Неподдерживаемая кодировка GitHub');
      let content; try { content = ghDecode(blob.content); } catch { skipped.push({ path:row.path, reason:'binary-or-size' }); continue; }
      bytes += new TextEncoder().encode(content).length;
      if (bytes > maxBytes) throw new Error('Pull превышает лимит памяти; результат не применён');
      files.push({ path:row.path, content, sha:row.sha, originalContent:content, dirty:false });
    }
    return { owner, repo, branch, headSha:head.commit.sha, treeSha, files, skipped };
  }
  async putFile(owner, repo, path, { content, sha, branch, message } = {}, options = {}) {
    if (typeof content !== 'string' || typeof branch !== 'string' || !branch || typeof message !== 'string' || !message.trim() || message.length > 1000 || (sha !== undefined && !/^[a-f0-9]{40,64}$/.test(sha))) throw new Error('Укажите содержимое, ветку, commit message и корректный SHA');
    const result = await this.#request(ghRepo(owner, repo) + '/contents/' + ghPath(path), { ...options, method:'PUT', body:{ message:message.trim(), content:ghEncode(content), branch, ...(sha ? { sha } : {}) } });
    if (!/^[a-f0-9]{40,64}$/.test(result?.content?.sha || '')) throw new Error('Запись могла пройти, но GitHub не вернул SHA; сделайте pull перед повтором');
    return { path, sha:result.content.sha, commitSha:result.commit?.sha, originalContent:content, dirty:false };
  }
  async pushFiles(owner, repo, branch, files, message, { signal, onCommitted } = {}) {
    if (!Array.isArray(files) || files.length > 500) throw new Error('Некорректный список push');
    const changed = files.filter(file => file.dirty === true || file.content !== file.originalContent), paths = new Set();
    // Validate the entire batch before the first remote mutation.
    for (const file of changed) {
      ghPath(file.path); if (paths.has(file.path)) throw new Error('Повтор пути push'); paths.add(file.path);
      if (typeof file.content !== 'string' || (file.sha !== undefined && !/^[a-f0-9]{40,64}$/.test(file.sha))) throw new Error('Некорректный файл push'); ghEncode(file.content);
    }
    if (typeof message !== 'string' || !message.trim() || message.length > 1000 || typeof branch !== 'string' || !branch) throw new Error('Укажите ветку и commit message');
    const committed = [];
    try {
      for (const file of changed) {
        const result = await this.putFile(owner, repo, file.path, { content:file.content, sha:file.sha, branch, message }, { signal });
        committed.push(result);
        if (onCommitted) await onCommitted(result); // Studio persists each SHA/reset only after confirmed PUT.
      }
      return { committed };
    } catch (error) { error.committed = committed; throw error; } // Multi-file Contents PUT is deliberately non-atomic.
  }
  async createBranch(owner,repo,base,branch,options={}) {
    if(typeof branch!=='string'||branch.length>180||!/^klee\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)||/\.\.|\/\/|[.]lock(?:\/|$)|[./]$/.test(branch)||branch===base)throw new Error('Укажите новую ветку klee/имя');
    const head=await this.getBranch(owner,repo,base,options),sha=head?.commit?.sha;
    if(!/^[a-f0-9]{40,64}$/.test(sha||''))throw new Error('GitHub не вернул SHA базовой ветки');
    const result=await this.#request(ghRepo(owner,repo)+'/git/refs',{...options,method:'POST',body:{ref:'refs/heads/'+branch,sha}});
    if(result?.ref!=='refs/heads/'+branch)throw new Error('Создание ветки не подтверждено; проверьте GitHub перед повтором');return result;
  }
  async createPullRequest(owner,repo,{base,head,title,body='Изменения подготовлены в klee Code.'},options={}) {
    if(!base||!head||base===head||typeof title!=='string'||!title.trim()||title.length>250)throw new Error('Укажите разные base/head и заголовок PR');
    const result=await this.#request(ghRepo(owner,repo)+'/pulls',{...options,method:'POST',body:{base,head,title:title.trim(),body:String(body).slice(0,10000)}});
    if(!/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(result?.html_url||''))throw new Error('PR мог быть создан; проверьте GitHub перед повтором');return result;
  }
  abort() { for (const controller of this.#controllers) controller.abort(); }
  dispose() { this.#closed = true; this.abort(); this.#unwatch?.(); }
}
