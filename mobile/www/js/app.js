import {Capacitor} from '@capacitor/core';
import {App} from '@capacitor/app';
// Visibility is not cancellation. This does not survive Android force-stop/process death.
export function installStreamLifecycle(controller){
 let disposed=false,listener;
 if(Capacitor.isNativePlatform())void App.addListener('appStateChange',event=>{if(disposed)return;if(event.isActive)controller.emit();else void controller.checkpoint();}).then(value=>{if(disposed)void value.remove();else listener=value;}).catch(()=>{});
 return ()=>{disposed=true;void listener?.remove();};
}
