function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
export class GitHubClient {
  constructor(settings) {
    this.api = String(settings.githubApi || 'https://api.github.com').replace(/\/$/, '');
    this.token = String(settings.githubToken || '').trim();
    this.author = settings.githubAuthor || 'Fed.ai <bot@fed.ai>';
  }
  async req(method, path, body) {
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.api}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
    if (!res.ok) {
      const err = new Error(data?.message || `GitHub ${res.status}`);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }
  async me() { return this.req('GET', '/user'); }
  async repos() {
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const data = await this.req('GET', `/user/repos?per_page=100&page=${page}&sort=updated`);
      if (!Array.isArray(data) || !data.length) break;
      out.push(...data.map(r => ({ full_name: r.full_name, name: r.name, private: r.private, default_branch: r.default_branch, html_url: r.html_url })));
    }
    return out;
  }
  async branches(repo) {
    const data = await this.req('GET', `/repos/${repo}/branches?per_page=100`);
    return (data || []).map(b => ({ name: b.name, sha: b.commit?.sha }));
  }
  async tree(repo, branch) {
    const ref = await this.req('GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
    const sha = ref.object?.sha;
    const data = await this.req('GET', `/repos/${repo}/git/trees/${sha}?recursive=1`);
    return { sha, tree: (data.tree || []).filter(t => t.type === 'blob').map(t => ({ path: t.path, sha: t.sha, size: t.size })) };
  }
  async readFile(repo, branch, path) {
    const data = await this.req('GET', `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`);
    if (data.encoding === 'base64') return b64decode(data.content);
    return String(data.content || '');
  }
  async createBlob(repo, content) {
    return this.req('POST', `/repos/${repo}/git/blobs`, { content: b64encode(content), encoding: 'base64' });
  }
  async commitChanges(repo, branch, changes, message) {
    const ref = await this.req('GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
    const baseSha = ref.object?.sha;
    const treeEntries = [];
    for (const change of changes) {
      if (change.deleted) {
        treeEntries.push({ path: change.path, mode: '100644', type: 'blob', sha: null });
      } else {
        const blob = await this.createBlob(repo, change.content);
        treeEntries.push({ path: change.path, mode: '100644', type: 'blob', sha: blob.sha });
      }
    }
    const tree = await this.req('POST', `/repos/${repo}/git/trees`, { base_tree: (await this.req('GET', `/repos/${repo}/git/commits/${baseSha}`)).tree.sha, tree: treeEntries });
    const [name, email] = this.parseAuthor();
    const commit = await this.req('POST', `/repos/${repo}/git/commits`, {
      message,
      tree: tree.sha,
      parents: [baseSha],
      author: { name, email },
      committer: { name, email }
    });
    await this.req('PATCH', `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: commit.sha });
    return { commit: commit.sha, url: commit.html_url, files: changes.map(c => c.path) };
  }
  parseAuthor() {
    const m = String(this.author).match(/^(.*?)\s*<([^>]+)>$/);
    return m ? [m[1].trim() || 'Fed.ai', m[2].trim()] : ['Fed.ai', 'bot@fed.ai'];
  }
  async commits(repo, branch) {
    const data = await this.req('GET', `/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=20`);
    return (data || []).map(c => ({ sha: c.sha, message: c.commit?.message || '', date: c.commit?.author?.date || '', url: c.html_url }));
  }
}
