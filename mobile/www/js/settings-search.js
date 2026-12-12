import {fuzzyFilterList,searchCategoryFor} from './fuzzy-search.js';
import {backDispatcher} from './android.js';
export function normalizeSettingsQuery(value){return String(value||'').trim().replace(/\s+/g,' ').slice(0,64);}
export function safeSearchHistory(values){return [...new Set((Array.isArray(values)?values:[]).filter(v=>typeof v==='string').map(normalizeSettingsQuery).filter(v=>v&&!/(?:sk-|ghp_|github_pat_|bearer\s|AIza)[\w-]*/i.test(v)&&!/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(v)))].slice(0,6);}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;}
export function mountSettingsSearch({uid,layer,root,page,wrap,input,isDetail=()=>false}){
 const sheet=layer.querySelector('.sheet'),panel=el('section','settings-find-panel');panel.id='settingsSearchResults';panel.hidden=true;panel.setAttribute('aria-label','Поиск по настройкам');
 const live=el('div','settings-find-live');live.setAttribute('role','status');live.setAttribute('aria-live','polite');
 const closeButton=el('button','settings-search-close','×');closeButton.type='button';closeButton.setAttribute('aria-label','Закрыть поиск');closeButton.hidden=true;wrap.append(closeButton);sheet.append(panel);
 input.setAttribute('aria-label','Поиск в настройках');input.setAttribute('aria-controls',panel.id);input.setAttribute('aria-expanded','false');input.autocomplete='off';input.spellcheck=false;input.enterKeyHint='search';
 const key='klee:settings-search:'+uid;let recent=[],opened=false,disposed=false;
 try{recent=safeSearchHistory(JSON.parse(localStorage.getItem(key)||'[]'));}catch{}
 const rows=()=>[...root.querySelectorAll('.settings-row[data-search]:not([hidden])')];
 function safeCaption(node){const copy=node.cloneNode(true);copy.querySelectorAll('input,textarea,select,pre,[hidden],[data-secret]').forEach(n=>n.remove());return copy.textContent.trim();}
 function find(q){
  const entries=rows().map(node=>({title:node.getAttribute('aria-label')||safeCaption(node),subtitle:node.dataset.search||'',category:node.dataset.searchCategory||searchCategoryFor(node.getAttribute('aria-label')||safeCaption(node)),node}));
  if(isDetail())for(const node of page.querySelectorAll('.settings-row,label,.settings-group>h3,.card>h3,button.btn')){if(node.matches('[hidden],[data-secret]')||node.parentElement?.closest('[data-secret]'))continue;const title=node.getAttribute('aria-label')||safeCaption(node);if(!title)continue;entries.push({title,category:searchCategoryFor(title),node,detail:true});}
  return fuzzyFilterList(entries,q);
 }
 function persist(){try{localStorage.setItem(key,JSON.stringify(recent));}catch{}}
 function remember(value){const clean=normalizeSettingsQuery(value);if(!clean)return;recent=safeSearchHistory([clean,...recent.filter(v=>v.toLocaleLowerCase()!==clean.toLocaleLowerCase())]);persist();}
 function close(){if(!opened)return;opened=false;layer.classList.remove('settings-finding');wrap.classList.remove('is-searching');panel.hidden=true;closeButton.hidden=true;input.setAttribute('aria-expanded','false');input.value='';input.blur();root.hidden=isDetail();page.hidden=!isDetail();}
 function navigate(result){const target=result.node||result;remember(input.value);close();if(result.detail){target.scrollIntoView({block:'center'});target.querySelector('input,select,button')?.focus({preventScroll:true});}else target.click();}
 function group(title){const card=el('section','settings-find-card');card.append(el('h3','',title));panel.append(card);return card;}
 function render(){if(!opened||disposed)return;panel.replaceChildren();const q=normalizeSettingsQuery(input.value).toLocaleLowerCase();
  if(q){const matches=find(q),card=group('Результаты');live.textContent=matches.length?'Найдено разделов: '+matches.length:'Ничего не найдено';card.append(live);for(const result of matches){let copy;if(result.detail){copy=el('button','settings-row',result.title);copy.type='button';}else{copy=result.node.cloneNode(true);copy.removeAttribute('id');copy.querySelectorAll('[id]').forEach(n=>n.removeAttribute('id'));}copy.hidden=false;copy.removeAttribute('aria-busy');copy.disabled=false;copy.onclick=()=>navigate(result);card.append(copy);}if(!matches.length)card.append(el('p','settings-note','Попробуйте «тема», «лимиты», «история» или «PAT».'));}
  else{const topics=group('Темы настроек'),chips=el('div','settings-find-chips');for(const label of ['Общие','Использование и лимиты','Хранилище','История и данные']){const target=rows().find(n=>n.getAttribute('aria-label')===label);if(!target)continue;const chip=el('button','settings-find-chip',label);chip.type='button';chip.onclick=()=>navigate(target);chips.append(chip);}topics.append(chips);}
  const card=group('Последние запросы'),head=el('div','settings-find-history-actions'),clear=el('button','','Очистить все');clear.type='button';clear.disabled=!recent.length;clear.onclick=()=>{recent=[];persist();render();};head.append(clear);card.append(head);
  if(!recent.length)card.append(el('p','settings-note','Здесь появятся ваши запросы по настройкам.'));
  const chips=el('div','settings-find-chips');for(const value of recent){const holder=el('span','settings-find-recent'),pick=el('button','',value),remove=el('button','','×');pick.type=remove.type='button';pick.onclick=()=>{input.value=value;render();input.focus({preventScroll:true});};remove.setAttribute('aria-label','Удалить запрос '+value);remove.onclick=()=>{recent=recent.filter(v=>v!==value);persist();render();};holder.append(pick,remove);chips.append(holder);}card.append(chips);
 }
 function open(){if(disposed)return;opened=true;layer.classList.add('settings-finding');wrap.classList.add('is-searching');root.hidden=true;page.hidden=true;panel.hidden=false;closeButton.hidden=false;input.setAttribute('aria-expanded','true');render();}
 function change(){if(!opened)open();else render();}
 function keys(event){if(!opened||!layer.classList.contains('open'))return;if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();}else if(event.key==='Enter'&&event.target===input){event.preventDefault();remember(input.value);const q=normalizeSettingsQuery(input.value).toLocaleLowerCase(),matches=q?find(q):[];if(matches.length===1)navigate(matches[0]);else render();}}
 input.addEventListener('focus',open);input.addEventListener('input',change);document.addEventListener('keydown',keys,true);closeButton.addEventListener('click',close);
 const removeBack=backDispatcher.register(()=>{if(opened&&layer.classList.contains('open')){close();return true;}return false;},190);
 return {isOpen:()=>opened,close,refresh:()=>{if(opened)render();},dispose(){if(disposed)return;close();disposed=true;removeBack();input.removeEventListener('focus',open);input.removeEventListener('input',change);document.removeEventListener('keydown',keys,true);closeButton.removeEventListener('click',close);closeButton.remove();panel.remove();}};
}
