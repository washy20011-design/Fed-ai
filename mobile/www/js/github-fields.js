// Shared by transport, persistence and forms; never log or interpolate a PAT in URLs.
export function normalizeGitHubToken(value) {
  const token=typeof value==='string'?value.replace(/\s+/g,'').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g,''):'';
  if(!token)throw new Error('Введите GitHub PAT');
  return token;
}
export function normalizeGitHubRepository(value) {
  let repository=String(value??'').trim();
  if(/^https?:\/\//i.test(repository)){
    let url;try{url=new URL(repository);}catch{throw new Error('Укажите owner/repo или URL https://github.com/owner/repo');}
    if(url.protocol!=='https:'||url.hostname.toLowerCase()!=='github.com'||url.port||url.username||url.password||url.search||url.hash)throw new Error('Укажите URL репозитория https://github.com/owner/repo');
    repository=url.pathname.replace(/^\/|\/$/g,'');
  }
  repository=repository.replace(/\.git$/i,'');
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||repository.split('/').some(part=>['.','..'].includes(part)))throw new Error('Укажите owner/repo');
  return repository;
}
export function normalizeGitHubFields({token,repository,branch}={}) {
  return {token:normalizeGitHubToken(token),repository:normalizeGitHubRepository(repository),branch:String(branch??'').trim()};
}
