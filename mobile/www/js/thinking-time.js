// Local monotonic time from first reasoning chunk to first answer chunk, not provider CPU time.
const clock=()=>performance.now();
export const validThinkingDuration=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
export function thinkingIsActive(message){return message?.status==='streaming'&&message.thinkingTimerActive===true&&validThinkingDuration(message.thinkingStartedAtMono);}
export function thinkingElapsed(message,now=clock()){
 if(thinkingIsActive(message))return Math.max(0,now-message.thinkingStartedAtMono);
 return validThinkingDuration(message?.thinkingDurationMs)?message.thinkingDurationMs:null;
}
export function startThinking(message,now=clock()){
 message.thinkingStartedAtMono=now;message.thinkingTimerActive=true;delete message.thinkingDurationMs;
}
export function finishThinking(message,now=clock()){
 if(message.thinkingTimerActive===true&&validThinkingDuration(message.thinkingStartedAtMono))message.thinkingDurationMs=Math.max(0,Math.round(now-message.thinkingStartedAtMono));
 delete message.thinkingTimerActive;delete message.thinkingStartedAtMono;
 return message.thinkingDurationMs;
}
export function durableThinking(message,now=clock()){
 const saved={...message};
 if(message.thinkingTimerActive===true&&validThinkingDuration(message.thinkingStartedAtMono))saved.thinkingDurationMs=Math.max(0,Math.round(now-message.thinkingStartedAtMono));
 delete saved.thinkingTimerActive;delete saved.thinkingStartedAtMono;
 return saved;
}
export function thinkingSeconds(ms,{live=false}={}){return ((live?Math.floor(Math.max(0,ms)/100)/10:Math.max(0,ms)/1000)).toFixed(1);}
