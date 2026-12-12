import {depthPolicy,DEPTH_LEVELS} from './depth.js';
let current=null;
export function sanitizeChatPolicy(raw={}){
 const integer=(v,d,a,b)=>{if(v===undefined)return d;if(!Number.isSafeInteger(Number(v))||Number(v)<a||Number(v)>b)throw new Error('Некорректный лимит: '+v);return Number(v);};
 const contextTokens=integer(raw.contextTokens,24000,5000,24000),maxOutputTokens=integer(raw.maxOutputTokens,8000,1100,8000),levels={};
 for(const level of DEPTH_LEVELS){const base=depthPolicy(level),v=raw.levels?.[level]||{};const effort=v.effort===undefined?base.effort:v.effort;if(effort!==undefined&&!['none','low','medium','high','xhigh'].includes(effort))throw new Error('Некорректные усилия');levels[level]={maxTokens:integer(v.maxTokens,Math.min(base.maxTokens,maxOutputTokens),level==='min'?128:1100,maxOutputTokens),...(effort&&effort!=='none'?{effort}:{})};if(levels[level].effort&&levels[level].maxTokens<1100)throw new Error('Для усилий нужен выходной лимит минимум1100 токенов');}
 if(contextTokens<=Math.max(...Object.values(levels).map(v=>v.maxTokens))+1000)throw new Error('Контекст должен оставлять минимум1000 токенов для вопроса');
 return {enabled:raw.enabled===true,contextTokens,maxOutputTokens,systemPrompt:String(raw.systemPrompt||'').trim().slice(0,1000),levels};
}
export function setRuntimeChatPolicy(raw){current=raw?sanitizeChatPolicy(raw):null;}
export function getRuntimeChatPolicy(){return current?.enabled?current:null;}
export function withTokenCredit(status,credit=0){credit=Number.isSafeInteger(credit)&&credit>0?credit:0;return {...status,tokenCredit:credit,windowRemaining:status.windowRemaining+credit,weekRemaining:status.weekRemaining+credit,blocked:status.blocked&&!credit,...(credit?{retryInMs:0}: {})};}
