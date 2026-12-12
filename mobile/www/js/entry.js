import {reportStartupError,markStartup} from './startup-errors.js';
markStartup('loading');
void import('./main.js').catch(error=>{
 markStartup('failed');
 const screen=document.getElementById('chatScreen');if(screen)screen.inert=false;
 document.getElementById('auth')?.classList.remove('hidden');
 reportStartupError(error,error?.stack?.match(/([^/\s]+\.js)(?::\d+)/)?.[1]||'main.js');
});
