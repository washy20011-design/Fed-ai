import {GitHubClient} from './github.js';
import {readGitHubConnection,saveGitHubConnection} from './store.js';
import {element,button,normalizeGitHubFields} from './ui.js';
// Explicit connection only: verify read access, save locally, never commit or push.
export function openGitHubConnection({ui,uid,authorize,onConnected=async()=>{},client}){
 document.getElementById('layerGitHubConnect')?.remove();const panel=ui.createLayer('layerGitHubConnect','Подключить GitHub');panel.layer.classList.add('github-connect-layer');
 const config=readGitHubConnection(uid),github=client||new GitHubClient({uid,direct:true,authorize}),form=element('form','github-connect-form'),status=element('p','settings-note');status.setAttribute('role','status');let busy=false,closed=false;
 function field(label,name,type,value,placeholder){const wrap=element('label','settings-field',label),input=element('input');input.name=name;input.type=type;input.value=value;input.placeholder=placeholder;input.required=name!=='token'||!config.token;input.autocomplete=type==='password'?'new-password':'off';input.spellcheck=false;wrap.append(input);form.append(wrap);return input;}
 const token=field('GitHub Personal Access Token','token','password','','ghp_...'),repository=field('Репозиторий','repository','text',config.repository,'owner/repo'),branch=field('Ветка','branch','text',config.branch||'main','main');token.maxLength=4096;
 const save=button('Сохранить и подключить',null,'btn primary');save.type='submit';form.append(element('p','settings-note','PAT хранится только на устройстве для текущего аккаунта, без шифрования. Не передаётся AI. Для чтения нужны Metadata и Contents: read; запись требует Contents: write.'),save,status);panel.body.append(form);
 const close=()=>{closed=true;token.value='';if(!client)github.dispose();};panel.layer.addEventListener('fed-close',close,{once:true});
 form.onsubmit=e=>{e.preventDefault();if(busy||closed)return;busy=true;save.disabled=true;const entered=token.value;token.value='';status.textContent='Проверяем PAT, репозиторий и ветку…';void(async()=>{await authorize(uid);const fields=normalizeGitHubFields({token:entered||config.token,repository:repository.value,branch:branch.value}),result=await github.verifyConnection(fields);await authorize(uid);if(closed)return;saveGitHubConnection(uid,result);status.textContent='Подключение сохранено. Загружаем репозиторий…';await onConnected({repository:result.repository,branch:result.branch});if(!closed)panel.remove();})().catch(error=>{if(!closed)status.textContent=error.message;}).finally(()=>{busy=false;save.disabled=false;token.value='';});};
 ui.openLayer(panel.layer.id);return panel;
}
