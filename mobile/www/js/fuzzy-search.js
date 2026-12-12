// Local, dependency-free search. No network, persistence, DOM, or authorization side effects.
const RU='йцукенгшщзхъфывапролджэячсмитьбюё',EN="qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const ruToEn=Object.fromEntries([...RU].map((c,i)=>[c,EN[i]])),enToRu=Object.fromEntries([...EN].map((c,i)=>[c,RU[i]]));
const translit={а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'};
export function normalizeText(value){return String(value??'').toLowerCase().normalize('NFKC').replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').replace(/\s+/g,' ').trim();}
export function swapKeyboardLayout(value){const chars=[...String(value??'').toLowerCase()];return [chars.map(c=>ruToEn[c]??c).join(''),chars.map(c=>enToRu[c]??c).join('')];}
export function transliterateRuToEn(value){return [...normalizeText(value)].map(c=>translit[c]??c).join('');}
export function phoneticSkeleton(value){return transliterateRuToEn(value).replace(/sch|shch|zh|sh|ch|ts/g,'s').replace(/[aeiouy]/g,'a').replace(/[bp]/g,'p').replace(/[vf]/g,'f').replace(/[gkhcq]/g,'k').replace(/[dt]/g,'t').replace(/[zs]/g,'s').replace(/(.)\1+/g,'$1');}
// True unrestricted Damerau–Levenshtein, not optimal-string-alignment distance.
export function damerauLevenshtein(a,b){
 a=Array.from(String(a??''));b=Array.from(String(b??''));const m=a.length,n=b.length;if(!m)return n;if(!n)return m;
 const max=m+n,d=Array.from({length:m+2},()=>new Uint32Array(n+2)),last=new Map();d[0][0]=max;
 for(let i=0;i<=m;i++){d[i+1][0]=max;d[i+1][1]=i;}for(let j=0;j<=n;j++){d[0][j+1]=max;d[1][j+1]=j;}
 for(let i=1;i<=m;i++){let matched=0;for(let j=1;j<=n;j++){const i1=last.get(b[j-1])||0,j1=matched;let cost=1;if(a[i-1]===b[j-1]){cost=0;matched=j;}d[i+1][j+1]=Math.min(d[i][j]+cost,d[i+1][j]+1,d[i][j+1]+1,d[i1][j1]+i-i1-1+1+j-j1-1);}last.set(a[i-1],i);}
 return d[m+1][n+1];
}
export function bigramSimilarity(a,b){a=String(a??'');b=String(b??'');if(!a||!b)return 0;if(a===b)return 1;if(a.length<2||b.length<2)return 0;const counts=new Map();for(let i=0;i<a.length-1;i++){const s=a.slice(i,i+2);counts.set(s,(counts.get(s)||0)+1);}let common=0;for(let i=0;i<b.length-1;i++){const s=b.slice(i,i+2),n=counts.get(s)||0;if(n){common++;counts.set(s,n-1);}}return 2*common/(a.length+b.length-2);}
export const SEARCH_SYNONYMS_DICTIONARY=Object.freeze({
 github:['github','git','pat','repo','repository','branch','commit','push','pull','ghp','гитхаб','гит','гитхиб','гитхап','гитхуб','гидхаб','гитхабб','репозиторий','репузиторий','рмзиторий','роаозиторлй','репозитрий','репазиторий','репозитоий','репозеторий','репзиторий','репа','репо','ветка','пуш','пулл','токен гитхаб','подключить гитхаб','код','klee code','кли код','кли крд'],
 appearance:['внешний вид','тема','темная тема','светлая тема','авто тема','оформление','дизайн','дезайн','шрифт','размер текста','размер шрифта','жидкое стекло','liquid glass','стекло','размытие','блюр','анимации','цвет','палитра','акцент','интерфейс','тёмная','темняа','светляа'],
 general:['общие','основные','главные','язык','модель по умолчанию','стартовая модель','усилия','thinking','размышления','стриминг','звук','вибрация','хаптик','haptic','общие настройки'],
 usage:['использование','лимиты','лимити','токены','токины','такен','квоты','квота','лимит','расход','баланс','остаток','пакет','тариф','тарифы','торифы','подписка','подписки','сброс','окно','неделя','сжатие фото','качество фото','оригинал фото','без сжатия','none','lite','basic','plus','pro','ultra','max'],
 accounts:['учетные записи','аккаунты','акаунты','аккаунт','акаунт','профиль','профили','войти','выход','выйти','сменить аккаунт','переключить аккаунт','второй аккаунт','три аккаунта','добавить аккаунт','вход','регистрация','почта','email','логин','учётка','учетка'],
 security:['безопасность','пароль','пароьл','пороль','сменить пароль','сброс пароля','код','пин','защита','сессия','сессии','ключи доступа','приватность','вход админа','админ код'],
 storage:['хранилище','данные','кэш','кеш','очистить кэш','память','удалить чаты','история','экспорт','импорт','бэкап','резервная копия','файлы','вложения','место на диске'],
 projects:['проекты','проект','папки','инструкции проекта','системный промпт','контекст проекта','воркспейс','workspace','klee code','кли код','кли крд','студия','код'],
 connectors:['коннекторы','режимы','поиск в интернете','веб поиск','web search','инструменты','tools','слэш команды','команды','автопоиск','интернет','браузер'],
 admin:['админ панель','админка','админ','владелец','owner','пул ключей','api ключи','шлюз','провайдеры','ghostly','target-app','промокоды','выдать тариф','пользователи','привилегии','диагностика','журнал','логи','калибровка'],
 models:['модели','выбор модели','gpt','гпт','claude','клод','клауд','gemini','гемини','джемини','геминм','deepseek','дипсик','kimi','кими','glm','гмл','grok','грок','qwen','квен','sonnet','сонет','opus','опус','fable','фейбл','astra','астра','sol','сол','terra','терра','luna','луна','hydrogen','гидроген','neon','неон','argon','аргон','carbon','карбон']
});
for(const values of Object.values(SEARCH_SYNONYMS_DICTIONARY))Object.freeze(values);
const wordCache=new Map(),variantCache=new Map();let documents=new WeakMap();
function cacheSet(cache,key,value,limit){if(cache.size>=limit)cache.delete(cache.keys().next().value);cache.set(key,value);return value;}
export function clearFuzzySearchCaches(){wordCache.clear();variantCache.clear();documents=new WeakMap();}
function variants(word){if(variantCache.has(word))return variantCache.get(word);return cacheSet(variantCache,word,[...new Set([word,...swapKeyboardLayout(word)].flatMap(v=>[normalizeText(v),transliterateRuToEn(v)]).filter(Boolean))],2048);}
export function scoreWordMatch(queryWord,targetWord){
 const q=normalizeText(queryWord).slice(0,64),t=normalizeText(targetWord).slice(0,64);if(!q||!t)return 0;if(q===t)return 1;if(t.startsWith(q))return .96;if(q.length>=3&&t.includes(q))return .88;
 const key=q+'\0'+t;if(wordCache.has(key))return wordCache.get(key);let best=0;
 for(const v of variants(q)){if(v===t){best=.98;break;}if(v.length>=2&&t.startsWith(v)){best=Math.max(best,.92);continue;}if(v.length<=2||t.length<=2)continue;
  const max=Math.max(v.length,t.length),allowed=max<=4?1:max<=7?2:max<=10?3:4;if(Math.abs(v.length-t.length)>allowed)continue;
  const dist=damerauLevenshtein(v,t);if(dist<=allowed)best=Math.max(best,(1-dist/max)*.92);
  if(max>=5){const a=phoneticSkeleton(v),b=phoneticSkeleton(t);if(a.length>=3&&b.length>=3){const sim=1-damerauLevenshtein(a,b)/Math.max(a.length,b.length);if(sim>=.76)best=Math.max(best,sim*.84);const ac=a.replace(/a/g,''),bc=b.replace(/a/g,'');if(ac.length>=4&&ac===bc)best=Math.max(best,.78);}const dice=bigramSimilarity(v,t);if(dice>=.6)best=Math.max(best,dice*.8);}
 }
 return cacheSet(wordCache,key,best,8000);
}
function prepare(item){
 const title=String(item.title??item.name??''),subtitle=String(item.subtitle??''),text=String(item.text??''),keywords=Array.isArray(item.keywords)?item.keywords:[],category=item.category||'';
 const signature=[title,subtitle,text,keywords.join(' '),category].join('\0'),old=documents.get(item);if(old?.signature===signature)return old;
 const fields=[{text:normalizeText(title),weight:1},{text:normalizeText([subtitle,text,...keywords].join(' ')),weight:.97},{text:normalizeText((SEARCH_SYNONYMS_DICTIONARY[category]||[]).join(' ')),weight:.91}];
 const tokens=new Map();for(const field of fields)for(const word of field.text.split(' ')){if(word&&word.length<=64)tokens.set(word,Math.max(tokens.get(word)||0,field.weight));}
 const value={signature,fields,tokens:[...tokens]};documents.set(item,value);return value;
}
export function fuzzyScoreItem(query,item){
 const clean=normalizeText(query).slice(0,200);if(!clean)return 1;if(!item||typeof item!=='object')return 0;
 const doc=prepare(item),words=clean.split(' ').slice(0,12);let phrase=0;for(const f of doc.fields)if((' '+f.text+' ').includes(' '+clean+' '))phrase=Math.max(phrase,f.weight);
 if(phrase>=.99)return phrase;let sum=0;
 for(const word of words){let best=0;for(const [target,weight]of doc.tokens){best=Math.max(best,scoreWordMatch(word,target)*weight);if(best>=.99)break;}if(best<.45)return phrase;sum+=best;}
 return Math.max(phrase,sum/words.length);
}
export function fuzzyFilterList(items,query,threshold=.56){if(!normalizeText(query))return items.slice();return items.map((item,index)=>({item,index,score:fuzzyScoreItem(query,item)})).filter(r=>r.score>=threshold).sort((a,b)=>b.score-a.score||a.index-b.index).map(r=>r.item);}
export function searchCategoryFor(title){const s=normalizeText(title);for(const [key,pattern]of [['github',/github|репозитор|гитхаб/],['appearance',/внешний вид|тема|оформлен|шрифт/],['security',/безопасн|парол|приватност/],['accounts',/учетн|аккаунт|профиль/],['usage',/использован|лимит|тариф|токен|подписк/],['storage',/хранилищ|история|данные|кэш|кеш/],['projects',/проект|инструкц|klee code/],['connectors',/интернет|коннектор|команд|инструмент/],['models',/модел/],['general',/общие|основн/],['admin',/^админ панель$|^админка$/]])if(pattern.test(s))return key;return '';}
const modelAliases={gpt:['гпт'],claude:['клод','клауд'],gemini:['гемини','джемини','геминм'],deepseek:['дипсик'],kimi:['кими'],glm:['гмл'],grok:['грок'],qwen:['квен'],sonnet:['сонет','соннет'],opus:['опус'],fable:['фейбл'],astra:['астра'],sol:['сол'],terra:['терра'],luna:['луна'],hydrogen:['гидроген'],neon:['неон'],argon:['аргон'],carbon:['карбон']};
export function modelSearchItem(model){const terms=normalizeText([model.name,model.id,model.family].join(' ')).split(' ');return {...model,title:model.name||model.title||model.id,subtitle:[model.id,model.family].join(' '),keywords:[...(model.keywords||[]),...terms.flatMap(t=>modelAliases[t]||[])]};}
// Text-only ranges: callers construct <mark> with textContent, never query-derived HTML.
export function fuzzyMatchRanges(text,query){const words=normalizeText(query).split(' ').filter(Boolean).slice(0,12);if(!words.length)return [];const matches=[...String(text).matchAll(/[\p{L}\p{N}]+/gu)];const ranges=[];for(const q of words){let best=null,score=.64;for(const m of matches){const s=scoreWordMatch(q,m[0]);if(s>score){best=m;score=s;}}if(best)ranges.push([best.index,best.index+best[0].length]);}return [...new Map(ranges.map(r=>[r.join(':'),r])).values()].sort((a,b)=>a[0]-b[0]);}
