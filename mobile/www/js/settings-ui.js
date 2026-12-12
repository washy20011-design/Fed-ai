import {iconNode} from './icons.js';
import {mountSettingsShell} from './settings-shell.js';
import {initializeFirebase,requireUser,session,watchSession} from './firebase.js';
import {readGitHubConnection,saveGitHubConnection,loadSettings,loadModelsRoutingCache,saveQuickModels} from './store.js';
import {GitHubClient} from './github.js';
import {normalizeModel,normalizePlan,getEnabledModels,resolveQuickModels} from './config.js';
import {modelSelect} from './key-pool-ui.js';
import {element,button,guard,toast,passwordVisibilityButton,normalizeGitHubFields} from './ui.js';
import {doc,updateDoc} from 'firebase/firestore';
import {updateProfile,EmailAuthProvider,reauthenticateWithCredential,verifyBeforeUpdateEmail,updatePassword} from 'firebase/auth';
function field(form,label,name,{type='text',value='',required=false}={}){const row=element('div','settings-field'),caption=element('label','',label),input=element('input');input.id='settings-'+name;caption.htmlFor=input.id;row.dataset.search=label;input.setAttribute('aria-label',label);input.name=name;input.type=type;input.value=value;input.required=required;if(type==='password')input.autocomplete='new-password';row.append(caption,input);form.append(row);return input;}
function submit(form,label){const b=element('button','btn primary',label);b.type='submit';form.append(b);return b;}
async function photoData(file){if(!file)return '';if(!file.type.startsWith('image/')||file.size>10000000)throw new Error('Выберите фото до10МБ');const bitmap=await createImageBitmap(file);try{const c=document.createElement('canvas');c.width=160;c.height=160;const ctx=c.getContext('2d'),side=Math.min(bitmap.width,bitmap.height);ctx.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,160,160);const data=c.toDataURL('image/jpeg',.75);if(data.length>64000)throw new Error('Фото слишком большое');return data;}finally{bitmap.close();}}
export function mountSettings({ui,uid,engine,preferences,onPreferences,onModelsChanged=async()=>{},onGitHubConnected=async()=>{},onGitHubDisconnected=async()=>{}}){
 const {layer,body,remove}=ui.createLayer('layerSettings','Настройки');layer.classList.add('opaque-screen');let disposed=false,routing,editing=null;
 const github=new GitHubClient({uid,direct:true,authorize:requireUser});const error=element('p','hint');error.setAttribute('role','status');body.append(error);
 const profileCard=element('section','card');profileCard.dataset.testid='personal-profile';profileCard.append(element('h3','','Профиль'));
 const profileForm=element('form'),name=field(profileForm,'Отображаемое имя','displayName'),photo=field(profileForm,'Фото профиля','avatar',{type:'file'});photo.accept='image/*';
 const planRow=element('div','settings-field'),planLabel=element('label','','Статус профиля (Admin выдаётся только в админке)'),plan=element('select');plan.id='settings-plan';planLabel.htmlFor=plan.id;for(const value of ['none','lite','basic','plus','pro','ultra','max','admin']){const o=element('option','',value.toUpperCase());o.value=value;if(value==='admin')o.disabled=true;plan.append(o);}plan.disabled=true;planRow.append(planLabel,plan);profileForm.append(planRow);
 const profileStatus=element('p','hint');profileForm.append(element('p','hint','Семь пакетов: None, Lite, Basic, Plus, Pro, Ultra, Max. Платные пакеты выдаёт администратор после активации. Роль администратора, блокировка и баланс здесь не изменяются.'));submit(profileForm,'Сохранить профиль');profileForm.append(profileStatus);profileCard.append(profileForm);body.insertBefore(profileCard,error);
 profileForm.onsubmit=event=>{event.preventDefault();const selectedFile=photo.files[0],nextPlan=plan.value,nextName=name.value.trim();void(async()=>{requireUser(uid);if(!nextName||nextName.length>120)throw new Error('Имя от1до120символов');if(nextPlan!==normalizePlan(session().profile?.plan)&&!window.confirm('Изменить свой статус на '+nextPlan.toUpperCase()+'? Это изменит доступные модели и лимиты после публикации правил.'))return;const image=selectedFile?await photoData(selectedFile):undefined;requireUser(uid);await updateDoc(doc(initializeFirebase().db,'users',uid),{name:nextName,plan:nextPlan,...(image?{photoURL:image}:{}),updatedAt:new Date().toISOString()});await updateProfile(initializeFirebase().auth.currentUser,{displayName:nextName});photo.value='';profileStatus.textContent='Профиль сохранён';})().catch(e=>profileStatus.textContent=e.code==='permission-denied'?'Нужна публикация firestore.rules из обновления':e.message);};
 const security=element('section','card');security.append(element('h3','','Почта и пароль входа'));const securityForm=element('form'),email=field(securityForm,'Email входа','loginEmail',{type:'email'}),password=field(securityForm,'Новый пароль (пусто — не менять)','newPassword',{type:'password'}),currentPassword=field(securityForm,'Текущий пароль для подтверждения','currentPassword',{type:'password',required:true}),securityStatus=element('p','hint');password.minLength=6;submit(securityForm,'Обновить почту / пароль');securityForm.append(securityStatus);security.append(securityForm);body.insertBefore(security,error);
 securityForm.onsubmit=event=>{event.preventDefault();const nextEmail=email.value.trim(),nextPassword=password.value,old=currentPassword.value;password.value='';currentPassword.value='';void(async()=>{requireUser(uid);const user=initializeFirebase().auth.currentUser;await reauthenticateWithCredential(user,EmailAuthProvider.credential(user.email,old));if(nextPassword){await updatePassword(user,nextPassword);securityStatus.textContent='Пароль изменён. ';}if(nextEmail&&nextEmail!==user.email){await verifyBeforeUpdateEmail(user,nextEmail);securityStatus.textContent+='Письмо подтверждения отправлено на новый адрес. Email входа изменится после подтверждения.';}else if(!nextPassword)securityStatus.textContent='Изменений нет';})().catch(e=>securityStatus.textContent=e.message);};
 const preferencesCard=element('section','card');const preferencesTitle=element('h3','','Внешний вид и модель');preferencesTitle.prepend(iconNode('settings'));preferencesCard.append(preferencesTitle);const preferenceForm=element('form'),themeRow=element('div','settings-field'),themeLabel=element('label','','Тема'),theme=element('select');theme.id='settings-theme';themeLabel.htmlFor=theme.id;for(const [v,t]of [['auto','Авто'],['light','Светлая'],['dark','Тёмная']]){const o=element('option','',t);o.value=v;theme.append(o);}theme.onchange=()=>{void onPreferences({...preferences,theme:theme.value}).catch(e=>error.textContent=e.message);};themeRow.append(themeLabel,theme);const modelRow=element('div','settings-field'),modelLabel=element('label','','Модель');let model=modelSelect(preferences.model,normalizePlan(session().profile?.plan));model.id='settings-model';modelLabel.htmlFor=model.id;modelRow.append(modelLabel,model);preferenceForm.append(themeRow,modelRow);submit(preferenceForm,'Сохранить настройки');preferencesCard.append(preferenceForm);body.insertBefore(preferencesCard,error);preferenceForm.onsubmit=event=>{event.preventDefault();void onPreferences({...preferences,theme:theme.value,model:model.value}).then(()=>toast('Настройки сохранены')).catch(e=>error.textContent=e.message);};
 const quickCard=element('section','card');quickCard.dataset.testid='quick-model-settings';quickCard.append(element('h3','','Быстрые кнопки моделей'));const quickForm=element('form');quickCard.append(quickForm);body.insertBefore(quickCard,error);
 async function renderQuick(){const settings=await loadSettings(uid);routing=await loadModelsRoutingCache(uid);if(disposed)return;const values=resolveQuickModels(settings.quickModels,routing),catalog=getEnabledModels(routing);quickForm.replaceChildren();const selects=[];for(let i=0;i<4;i++){const row=element('div','settings-field'),l=element('label','','Слот '+(i+1)),s=element('select');s.id='settings-quick-'+i;s.name='quickModel'+(i+1);l.htmlFor=s.id;for(const m of catalog){const o=element('option','',m.name+' · '+m.id);o.value=m.id;s.append(o);}s.value=values[i];row.append(l,s);quickForm.append(row);selects.push(s);}submit(quickForm,'Сохранить быстрые модели');quickForm.onsubmit=event=>{event.preventDefault();void saveQuickModels(uid,selects.map(s=>s.value),routing).then(onModelsChanged).then(()=>toast('Быстрые модели сохранены')).catch(e=>error.textContent=e.message);};}
  const githubCard = element('section', 'card github-card'); githubCard.dataset.testid = 'github-settings';
  githubCard.append(element('h3', '', 'GitHub'), element('p', 'hint', 'Прямое подключение к api.github.com. PAT хранится локально без шифрования, отдельно для текущего аккаунта; приложение не передаёт его AI-провайдеру.'));
  const githubBody = element('div'); githubCard.append(githubBody); body.insertBefore(githubCard, error);
  let githubEpoch = 0, githubBusy = false, githubIdentity = '';
  function renderGitHub() {
    githubBody.replaceChildren();
    const config = readGitHubConnection(uid), hasToken = !!config.token;
    const connected = element('p', 'github-connection-state', githubIdentity || (hasToken ? 'PAT сохранён на устройстве. Соединение в этой сессии ещё не проверено.' : 'GitHub не подключён')); connected.dataset.githubState = '';
    const form = element('form'); form.dataset.testid = 'github-pat-form';
    const pat = field(form, hasToken ? 'Новый PAT (заменить сохранённый)' : 'GitHub Personal Access Token', 'githubPat', { type: 'password' });
    pat.placeholder='ghp_...';pat.maxLength = 4096; pat.spellcheck = false; pat.autocapitalize = 'none'; pat.autocomplete = 'new-password';
    const show = passwordVisibilityButton(pat);
    const repository = field(form, 'Репозиторий (owner/repo)', 'githubRepository', { value:config.repository, required:true }); repository.placeholder = 'washy20011-design/Fed-ai';
    const branch = field(form, 'Ветка', 'githubBranch', { value:config.branch || 'main' });
    const save = submit(form, 'Сохранить и подключить');
    const status = element('p', 'hint'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const actions = element('div', 'key-actions'); actions.append(show);
    function run(operation) {
      if (githubBusy || disposed) return; const epoch = githubEpoch; githubBusy = true;
      for (const node of githubBody.querySelectorAll('button, input')) node.disabled = true;
      status.textContent = 'Подключаемся к GitHub…';
      void (async () => { await requireUser(uid); await operation(() => !disposed && epoch === githubEpoch); })().catch(caught => { if (!disposed && epoch === githubEpoch) status.textContent = caught.message; }).finally(() => {
        pat.value = ''; pat.type = 'password';
        if (!disposed && epoch === githubEpoch) { githubBusy = false; for (const node of githubBody.querySelectorAll('button, input')) node.disabled = false; show.textContent = 'Показать PAT'; }
      });
    }
    form.onsubmit = event => {
      event.preventDefault(); const enteredToken=pat.value;pat.value='';
      run(async isCurrent => {
        const fields=normalizeGitHubFields({token:enteredToken.replace(/\s+/g,'').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g,'')||config.token,repository:repository.value,branch:branch.value});
        const result=await github.verifyConnection(fields),{token,repository:target,branch:ref}=result;
        repository.value=target;branch.value=ref;
        if (!isCurrent()) return;
        saveGitHubConnection(uid, { token, repository:target, branch:ref, login:result.login });
        githubIdentity = 'Подключено: @' + result.login + ' · ' + target + ' · ' + ref + (result.empty?' · пустой репозиторий':'');
        await onGitHubConnected({ repository:target, branch:ref }); if (isCurrent()) renderGitHub();
      });
    };
    if (hasToken) actions.append(button('Проверить подключение', () => run(async isCurrent => { const result = await github.verifyConnection(config); if (!isCurrent()) return; githubIdentity = 'Подключено: @' + result.login+' · '+result.repository+' · '+result.branch; connected.textContent = githubIdentity; status.textContent = result.empty?'Доступ подтверждён. Репозиторий пуст, файлов для Pull пока нет.':'PAT, репозиторий и ветка проверены'; }), 'btn'),
      button('Отключить', () => { if (window.confirm('Удалить локальное прямое подключение GitHub? Файлы останутся на устройстве.')) run(async isCurrent => { await onGitHubDisconnected(); await github.disconnect(); if (!isCurrent()) return; githubIdentity = ''; renderGitHub(); }); }, 'btn'));
    form.append(actions, status); githubBody.append(connected, element('p', 'hint', 'Доступ к выбранным репозиториям: Metadata read и Contents read/write. Политики организации и создание репозитория могут требовать дополнительных прав. 404 может скрывать отсутствие доступа PAT, а не ошибку адреса. Пустой репозиторий подключается без создания коммитов. Подключение загружает существующие файлы в klee Code. PAT не отправляется в профиль, облако или AI-запросы. Парольный сейф не требуется.'), form);
  }
  function clearGitHub() { githubEpoch++; github.abort(); githubBusy = false; githubIdentity = ''; for (const input of githubBody.querySelectorAll('input')) { input.value = ''; input.type = 'password'; } }

 function fillProfile(){const p=session().profile||{};name.value=p.name||'';plan.value=normalizePlan(p.plan);plan.setAttribute('aria-label','Пакет: '+plan.value.toUpperCase());email.value=session().user?.email||'';theme.value=preferences.theme==='system'?'auto':preferences.theme||'auto';const next=modelSelect(preferences.model,normalizePlan(p.plan),routing);model.replaceChildren(...Array.from(next.options));model.value=next.value;model.disabled=next.disabled;}
 const unwatch=watchSession(()=>{if(!disposed&&!layer.classList.contains('open'))fillProfile();});
 layer.addEventListener('fed-close',()=>{clearGitHub();password.value='';currentPassword.value='';photo.value='';});
 const shell=mountSettingsShell({ui,uid,engine,layer,body,profileCard,security,preferencesCard,quickCard,githubCard,preferences,onPreferences,getQuotaStatus:()=>engine.quota.status()});
 fillProfile();renderGitHub();void renderQuick().catch(e=>error.textContent=e.message);
 return {async open(){requireUser(uid);if(disposed)return;ui.closeDrawer();error.textContent='';fillProfile();shell.home();ui.openLayer('layerSettings');shell.refresh();try{const user=initializeFirebase().auth.currentUser;await user.reload();if(user.email&&user.email!==session().profile?.email){await user.getIdToken(true);await updateDoc(doc(initializeFirebase().db,'users',uid),{email:user.email,updatedAt:new Date().toISOString()});}}catch(e){error.textContent='Не удалось обновить email с сервера: '+e.message;}if(disposed)return;fillProfile();renderGitHub();await renderQuick();if(!disposed)shell.refresh();},dispose(){disposed=true;shell.dispose();clearGitHub();github.dispose();unwatch();editing?.remove();remove();}};
}
