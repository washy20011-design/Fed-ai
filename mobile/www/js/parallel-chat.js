import {installStreamLifecycle} from './app.js';
import {ChatController} from './chat.js';
export function parallelLimit(plan){return String(plan).toLowerCase()==='admin'?Infinity:['lite','basic','plus','pro','ultra','max'].includes(String(plan).toLowerCase())?3:1;}
export class ParallelChatController {
 constructor(options){this.options=options;this.sessions=new Map();this.latest=new WeakMap();this.current=null;this.reserved=new Set();this.disposed=false;this.activeStreams=Object.create(null);this.lastCount=-1;this.removeLifecycle=installStreamLifecycle(this);this.visibility=()=>{if(document.hidden)void this.checkpoint();else this.emit();};document.addEventListener('visibilitychange',this.visibility);this.pagehide=()=>void this.checkpoint();window.addEventListener('pagehide',this.pagehide);}
 get activeCount(){return [...this.sessions.values()].filter(c=>(this.latest.get(c)||c.snapshot()).streaming||this.reserved.has(c)).length;}
 get limit(){return parallelLimit(this.options.getPlan?.());}
 allowedNavigation(){if(this.options.canNavigate?.()===false)throw new Error('Подождите подготовки запроса');if(this.activeCount&&this.limit===1)throw new Error('Фоновая многопоточность доступна в Lite / Pro. Подключение: @Washybro — https://t.me/Washybro');}
 make(){let controller,wasStreaming=false;controller=new ChatController({...this.options,onChange:s=>{if(this.disposed)return;this.latest.set(controller,s);const completed=wasStreaming&&!s.streaming&&s.messages.at(-1)?.status==='complete';wasStreaming=s.streaming;if(completed)this.options.onCompleted?.(s);if(s.chat)this.sessions.set(s.chat.id,controller);this.sync();if(controller===this.current)this.options.onChange(s);}});return controller;}
 sync(){const next=Object.create(null);for(const [id,c] of this.sessions){const s=this.latest.get(c)||c.snapshot();if(s.streaming||this.reserved.has(c)){const tail=s.messages.at(-1);next[id]={abortController:{abort:()=>c.stop()},status:tail?.content?'streaming':'thinking',buffer:tail?.content||'',startedAt:this.activeStreams[id]?.startedAt||Date.now()};}}this.activeStreams=next;const count=Object.keys(next).length;if(count!==this.lastCount){this.lastCount=count;try{window.KleeBackgroundBridge?.setActiveCount(count);}catch(error){this.options.notify?.('Фоновый сервис недоступен: '+error.message);}window.dispatchEvent(new CustomEvent('klee-streams',{detail:{count,ids:Object.keys(next)}}));}}
 emit(){if(this.current&&!this.disposed)this.options.onChange(this.current.snapshot());}
 snapshot(){return this.current?.snapshot()||{chat:null,messages:[],streaming:false};}
 async newChat(options){this.allowedNavigation();const c=this.make();this.current=c;await c.newChat(options);this.emit();}
 async open(id){if(this.current?.snapshot().chat?.id===id){this.emit();return;}this.allowedNavigation();let c=this.sessions.get(id);if(!c){c=this.make();await c.open(id);}this.current=c;this.emit();}
 async run(method,args){if(!this.current)await this.newChat();const c=this.current;if(c.snapshot().streaming){if(method==='send')c.stop();return;}if(this.reserved.has(c))return;if(this.activeCount>=this.limit)throw new Error(this.limit===1?'Дождитесь ответа или подключите Lite / Pro через @Washybro':'Уже работают 3 чата. Дождитесь завершения одного ответа.');this.reserved.add(c);this.sync();try{return await c[method](...args);}finally{this.reserved.delete(c);this.sync();this.emit();}}
 clearOldContext(){return this.current?.clearOldContext();}
 deleteMessage(...a){return this.current?.deleteMessage(...a);}
 continueAnswer(...a){return this.run('continueAnswer',a);} branch(...a){return this.current?.branch(...a);}
 reviewQuiz(...a){return this.run('reviewQuiz',a);}
 send(...a){return this.run('send',a);} regenerate(...a){return this.run('regenerate',a);} editAndRegenerate(...a){return this.run('editAndRegenerate',a);} compact(...a){return this.run('compact',a);}
 stop(){this.current?.stop();} refresh(){return this.current?.refresh();} rate(...a){return this.current?.rate(...a);} editMemory(...a){return this.current?.editMemory(...a);}
 async checkpoint(){await Promise.all([...this.sessions.values()].map(c=>c.checkpoint().catch(e=>this.options.notify?.('Не удалось сохранить прогресс: '+e.message))));}
 dispose(){this.disposed=true;this.removeLifecycle();document.removeEventListener('visibilitychange',this.visibility);window.removeEventListener('pagehide',this.pagehide);for(const c of new Set([...this.sessions.values(),this.current].filter(Boolean)))c.dispose();this.sessions.clear();this.reserved.clear();this.sync();}
}
