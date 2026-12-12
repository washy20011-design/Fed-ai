import {canViewApiMetrics} from './metrics-visibility.js';
import {session,watchSession} from './firebase.js';
import {readPersonalSettings,savePersonalSettings} from './store.js';
import {element,button} from './ui.js';
const metricViews=new WeakMap();
import {watchKeyMetrics,keyMetricRows} from './key-metrics.js';
export function usagePercent(used,total){return total>0?Math.max(0,Number(used)||0)/total*100:0;}
const number=value=>Math.max(0,Number(value)||0).toLocaleString('ru-RU');
const percent=value=>Number(value.toFixed(1)).toLocaleString('ru-RU')+'%';
function pill(text){return element('span','usage-value-pill',text);}
function meter(title,used,total,{subtitle='',unknown=false}={}){
 const card=element('section','usage-meter-card'),head=element('div','usage-meter-head'),p=usagePercent(used,total);head.append(element('h3','',title),pill(unknown?'Нет точного usage':percent(p)));card.append(head);
 const count=element('div','usage-meter-count');count.append(element('strong','',unknown?'—':number(used)),element('span','', ' / '+number(total)+' ток.'));card.append(count);
 const progress=element('progress','usage-meter-progress');progress.max=Math.max(1,total);progress.value=unknown?0:Math.min(total,used);progress.setAttribute('aria-label',title);card.append(progress);
 if(subtitle)card.append(element('p','usage-meter-sub',subtitle));return card;
}
function row(label,value){const r=element('div','usage-kv');r.append(element('span','',label),pill(value));return r;}
export function renderUsageDashboard(container,{chat={},messages=[],status,policy,storage={},contextLimit=1000000,uid,engine,getSession=session}){
 metricViews.get(container)?.();container.classList.add('usage-modal-dashboard');container.replaceChildren();
 const adminMetrics=canViewApiMetrics(getSession(),uid);
 if(engine&&uid&&adminMetrics)mountKeyBalance(container,{uid,engine,getSession});
 const plan=element('div','usage-modal-heading');plan.append(element('h3','','Текущий чат'),pill(status.plan==='admin'?'Admin · Безлимит ∞':String(status.plan||'basic').toUpperCase()));container.append(plan);
 const grid=element('div','usage-meter-grid'),limit=contextLimit;
 grid.append(meter('Потрачено в чате',chat.chatTokensSpent||0,limit,{subtitle:chat.tokenSpendEstimated?'Подтверждённая часть API usage. Для части запросов точный расход недоступен.':'Пользовательская стоимость задач и фото. Физический API-баланс учитывается отдельно.'}));
 let rawContext;if(adminMetrics){rawContext=meter('Активный контекст',chat.activeContextTokens||0,limit,{unknown:!!chat.activeContextEstimated,subtitle:'API usage последнего запроса.'});grid.append(rawContext);}
 const reset=value=>{if(!Number.isFinite(Number(value))||Number(value)<=0)return 'не указан';const ms=Math.max(0,Number(value)-Date.now()),minutes=Math.ceil(ms/60000);return Math.floor(minutes/60)+' ч '+minutes%60+' мин · '+new Date(value).toLocaleString('ru-RU');};
 if(!status.bypass&&!['max','admin'].includes(status.plan)){grid.append(meter('Лимит окна / '+(policy.windowMs/3600000)+' ч',status.usage?.windowUsed||0,policy.windowTokens,{subtitle:'Сброс: '+reset(status.usage?.windowResetAt)}));
 grid.append(meter('Недельный лимит',status.usage?.weekUsed||0,policy.weekTokens,{subtitle:'Сброс: '+reset(status.usage?.weekResetAt)}));}else{const unlimited=element('section','usage-meter-card');unlimited.append(element('h3','',(status.plan==='max'?'Max':'Admin (bypass)')+' · Безлимит ∞'),element('p','usage-meter-sub','Бессрочно. Квоты приложения не ограничивают отправку. Ограничения провайдера и устройства остаются.'));grid.append(unlimited);}container.append(grid);
 const rest=element('section','usage-meter-card');rest.append(row('Осталось в окне',(status.bypass||['max','admin'].includes(status.plan))?'Безлимит ∞':number(status.windowRemaining)+' ток.'),row('Осталось за неделю',(status.bypass||['max','admin'].includes(status.plan))?'Безлимит ∞':number(status.weekRemaining)+' ток.'));if(status.bypass)rest.append(element('p','usage-meter-sub',status.plan==='admin'?'Пакет Admin: квоты приложения не списываются.':'Администратор: обход списания включён.'));if(status.pending)rest.append(row('Ожидает синхронизации',number(status.pending)));container.append(rest);
 if(uid)mountPhotoCompressionToggle(container,{uid,getTier:()=>status.plan});
 const local=element('section','usage-meter-card');local.append(element('h3','','На устройстве'),row('Файлы',(Number(storage.fileBytes||0)/1048576).toLocaleString('ru-RU',{maximumFractionDigits:1})+' МБ'),row('Квота WebView',storage.browserQuota?(storage.browserQuota/1073741824).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ГБ':'Недоступна'));container.append(local);
 if(!adminMetrics)return;
 const details=element('details','usage-api-details');details.append(element('summary','','Usage по ответам · '+messages.filter(m=>m.usage).length));
 for(const m of messages.filter(m=>m.usage)){const card=element('section','usage-api-card'),u=m.usage;card.append(element('h4','',m.model||m.modelId||'Модель'),row('Входные',u.prompt_tokens===undefined?'Не передано':number(u.prompt_tokens)),row('Выходные',u.completion_tokens===undefined?'Не передано':number(u.completion_tokens)),row('Всего',u.total_tokens===undefined?'Не передано':number(u.total_tokens)));if(m.accounting?.source==='estimate')card.append(element('p','usage-meter-sub','Локальная оценка — не подтверждённый API usage.'));details.append(card);}container.append(details);
 let stop=()=>{};const observer=new MutationObserver(()=>{if(!details.isConnected){stop();observer.disconnect();metricViews.delete(container);}});
 const cleanup=()=>{stop();observer.disconnect();metricViews.delete(container);};metricViews.set(container,cleanup);
 stop=watchSession(()=>{if(!canViewApiMetrics(getSession(),uid)){details.remove();rawContext?.remove();}});
 if(container.isConnected)observer.observe(document.body,{childList:true,subtree:true});
}

export function mountPhotoCompressionToggle(container,{uid,getTier}){
 const card=element('section','usage-meter-card'),label=element('label','settings-row'),words=element('span','settings-row-copy','Отправлять фото без сжатия (только Pro/Admin)'),toggle=element('input','admin-ios-toggle'),note=element('p','usage-meter-sub','По умолчанию выключено. Free: 896 px / JPEG 0.68; Pro/Admin: 1440 px / JPEG 0.82. Оригиналы могут быть отклонены предохранителем веса запроса. Сжатие может ухудшить мелкий текст.');
 toggle.type='checkbox';toggle.setAttribute('role','switch');toggle.setAttribute('aria-label',words.textContent);toggle.id='allowUncompressedPhotos';label.append(words,toggle);card.append(label,note);container.append(card);
 function refresh(){const allowed=['pro','ultra','max','admin'].includes(getTier());toggle.disabled=!allowed;toggle.checked=allowed&&readPersonalSettings(uid).allowUncompressedPhotos===true;}
 toggle.onchange=()=>{if(!['pro','ultra','max','admin'].includes(getTier())){refresh();return;}try{savePersonalSettings(uid,{allowUncompressedPhotos:toggle.checked===true});}catch(error){note.textContent='Не удалось сохранить настройку: '+error.message;}refresh();};refresh();return {refresh};
}


export function mountKeyBalance(container,{uid,engine,getSession=session,subscribe=watchSession}){
 if(!canViewApiMetrics(getSession(),uid))return {refresh(){},dispose(){}};
 const card=element('section','usage-meter-card key-balance-card'),content=element('div'),note=element('p','usage-meter-sub','Локальный остаток: расход ответов вычитается автоматически. Не серверная выписка.');
 card.append(element('h3','','Баланс ключа'),content,note);container.append(card);
 let disposed=false,busy=false,again=false,entry;
 async function refresh(){if(disposed)return;if(!canViewApiMetrics(getSession(),uid)){dispose();return;}if(busy){again=true;return;}busy=true;try{entry=await engine.balanceSummary();if(disposed)return;if(!canViewApiMetrics(getSession(),uid)){dispose();return;}content.replaceChildren();if(!entry){content.append(element('p','','Ключ не настроен'));return;}for(const [label,value]of keyMetricRows(entry.metrics).filter(([label])=>label==='Баланс ключа'))content.append(row(label,value));}catch{if(!disposed)content.textContent='Баланс временно недоступен';}finally{busy=false;if(again){again=false;void refresh();}}}
 const calibrate=button('Калибровать остаток',()=>{void(async()=>{try{if(!canViewApiMetrics(getSession(),uid)){dispose();return;}if(!entry)return;const answer=window.prompt('Текущий остаток ключа в токенах',String(entry.metrics.remainingTokens??''));if(answer===null)return;const text=answer.replace(/\s/g,'');if(!/^\d+$/.test(text))throw new Error('Введите целое число');if(!canViewApiMetrics(getSession(),uid)){dispose();return;}await engine.calibrateBalance(entry.id,Number(text));await refresh();}catch(error){note.textContent=error.message;}})();},'btn');card.append(calibrate);
 const unwatch=watchKeyMetrics(uid,()=>void refresh());
 let unwatchSession=()=>{};
 const observer=new MutationObserver(()=>{if(!card.isConnected)dispose();});
 // Settings pages may be constructed off-DOM: start removal observation after insertion.
 let attached=container.isConnected;const attachObserver=new MutationObserver(()=>{if(container.isConnected){attached=true;attachObserver.disconnect();observer.observe(document.body,{childList:true,subtree:true});}});
 if(attached)observer.observe(document.body,{childList:true,subtree:true});else attachObserver.observe(document.body,{childList:true,subtree:true});
 function dispose(){if(disposed)return;disposed=true;unwatch();unwatchSession();observer.disconnect();attachObserver.disconnect();card.remove();}
 unwatchSession=subscribe(()=>{if(!canViewApiMetrics(getSession(),uid))dispose();});if(disposed)unwatchSession();
 void refresh();return {refresh,dispose};
}
