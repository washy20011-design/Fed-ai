export const MB=1024*1024;
export const fileLimit=profile=>profile?.role==='admin'?1024*MB:25*MB;
export const ignored=path=>/(^|\/)(node_modules|\.git|__pycache__|build|dist|\.venv|vendor|coverage)(\/|$)/i.test(path)||/(^|\/)\.env(?:\.|$)|\.(pem|key|keystore|jks)$/i.test(path);
export const isCode=path=>/\.(txt|md|py|js|jsx|ts|tsx|json|html|css|scss|java|kt|kts|xml|yaml|yml|toml|ini|csv|sql|sh|go|rs|c|h|cpp|swift|vue|svelte|rb|php|dart)$/i.test(path)||/(^|\/)(Dockerfile|Makefile)$/i.test(path);
export function safePath(path){const p=path.replace(/\\/g,'/');if(p.startsWith('/')||p.split('/').includes('..')||p.includes('\0'))throw Error('Небезопасный путь в архиве');return p;}
export function imageSize(width,height){const ratio=Math.min(1,1600/Math.max(width,height));return {width:Math.max(1,Math.round(width*ratio)),height:Math.max(1,Math.round(height*ratio))};}
export function rankPath(path,query){const words=query.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu)||[];return words.reduce((s,w)=>s+(path.toLowerCase().includes(w)?10:0),0);}
