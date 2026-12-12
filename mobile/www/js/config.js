import {LEGACY_MODELS} from './legacy-models.js';
// Explicit owner/code activation policy. WA is an entry code, not a secret in an APK.
// Local UI visibility is not server authorization. Critical writes still require fresh rights.
export function isAdminProfile(profile) {
  return !!profile && profile.disabled !== true && (profile.role === 'admin' || profile.role === 'owner' || profile.isAdmin === true);
}
export const OWNER_ADMIN_EMAILS = Object.freeze(['washy20011@gmail.com']);
export const ADMIN_ENTRY_CODE = 'WA';
export function isOwnerAdminEmail(email) {
  return typeof email === 'string' && OWNER_ADMIN_EMAILS.includes(email.trim().toLowerCase());
}
export function isValidAdminCode(code) {
  return typeof code === 'string' && code.trim() === ADMIN_ENTRY_CODE;
}

export const DEFAULT_BASE_URL = 'https://tokify.sale/v1';
export const FAILOVER_POOL_VERSION = 2929;
export const DEFAULT_FAILOVER_KEY = Object.freeze({
 id:'target-failover-2929', name:'Резерв (target-app.shop)', label:'Резерв (target-app.shop)',
 baseUrl:'https://api.target-app.shop/v1', apiKey:'',
 key:'', role:'failover', enabled:true, addedAt:0
});
export function isTargetGateway(baseUrl=''){
 try{const host=new URL(baseUrl).hostname.toLowerCase();return host==='target-app.shop'||host.endsWith('.target-app.shop');}catch{return false;}
}
export function migrateFailoverPool(keys,version=0){
 const original=Array.isArray(keys)?keys:[];
 if(version>=FAILOVER_POOL_VERSION)return {keys:original,version,added:false};
 // Wait for the user's actual Ghostly primary; never invent or replace its credential.
 if(!original.some(entry=>{try{return new URL(entry.baseUrl||'').hostname==='ai.ghostly.su';}catch{return false;}}))return {keys:original,version,added:false};
 const existing=original.some(entry=>entry.id===DEFAULT_FAILOVER_KEY.id||isTargetGateway(entry.baseUrl));
 if(!DEFAULT_FAILOVER_KEY.key||existing||original.length>=64)return {keys:original,version:FAILOVER_POOL_VERSION,added:false};
 return {keys:[...original,{...DEFAULT_FAILOVER_KEY}],version:FAILOVER_POOL_VERSION,added:true};
}
export const TARGET_GATEWAY_MODELS=Object.freeze({
  "gemini-3.5-flash-lite": "gemini-3-5-flash-lite",
  "gemini-3.6-flash": "gemini-3-6-flash",
  "gemini-3.8-flash": "gemini-3-8-flash",
  "gemini-4-hydrogen": "gemini-4-hydrogen",
  "gemini-4-neon": "gemini-4-neon",
  "gemini-4-argon": "gemini-4-argon",
  "gemini-carbon": "gemini-4-carbon",
  "gpt-6-luna": "gpt-6-luna",
  "gpt-6-sol": "gpt-6-sol",
  "gpt-6-astra": "gpt-6-astra",
  "gpt-6.1-sol": "gpt-6-1-sol",
  "gpt-6.1-terra": "gpt-6-1-terra",
  "gpt-6.2-sol": "gpt-6-2-sol",
  "gpt-6.2-astra": "gpt-6-2-astra",
  "haiku-5.5": "haiku-5-5",
  "sonnet-5": "claude-sonnet-5",
  "sonnet-5.5": "claude-sonnet-5-5",
  "opus-5": "claude-opus-5",
  "opus-5.5": "claude-opus-5-5",
  "fable-5.1": "claude-fable-5-1",
  "fable-5.2": "claude-fable-5-2",
  "deepseek-flash": "deepseek-flash",
  "deepseek-v4.1": "deepseek-4-1",
  "deepseek-v4.1-flash-1017": "deepseek-v4-1-flash-1017",
  "deepseek-r1": "deepseek-r1",
  "kimi-k2.7": "kimi-k2-7",
  "kimi-k3": "kimi-k3",
  "kimi-k3.1-pro": "kimi-k3-1-pro",
  "kimi-k3.1-pro-highspeed": "kimi-k3-1-pro-highspeed",
  "glm-5.3": "glm-5-3",
  "glm-5.3-flash": "glm-5-3-flash",
  "glm-5.4": "glm-5-4",
  "grok-4.6": "grok-4-6",
  "grok-4.7": "grok-4-7",
  "qwen-3.7-flash": "qwen-3-7-flash",
  "qwen-3.8-max": "qwen-3-8-max"
});
const targetCanonicalIds=new Map(Object.entries(TARGET_GATEWAY_MODELS).map(([id,wire])=>[wire,id]));
// Keep the envelope version: changing it would invalidate existing AES-GCM AAD.
export const SETTINGS_VERSION = 1;
export const SESSION_CACHE_KEY = 'fed-ai-session-snapshot-v1';
export const UI_CACHE_PREFIX = 'fed-ai-ui-snapshot-v1:';
export const GATEWAY_MAX_KEYS = 64;
export const HOUR_MS = 60 * 60 * 1000;
export const WEEK_MS = 7 * 24 * HOUR_MS;
export const PROFILE_PLANS = Object.freeze(['none','lite','basic','plus','pro','ultra','max','admin']);
export const LEGACY_PLAN_MAP = Object.freeze({ free:'none' });

export function classifyModel(id){
 id=canonicalModelId(id);
 if(['glm-5.3','glm-5.3-flash','deepseek-flash'].includes(id))return 'light';
 if(/astra|fable|mythos|carbon|argon|reasoning|(?:^|-)o[134](?:-|$)/i.test(id))return 'heavy';
 if(/luna|nano|haiku|sonnet|hydrogen|flash|grok-4\.6|kimi-k(?:2\.7|3)$/.test(id))return 'light';
 return 'medium';
}
export function minimumModelPlan(id,tierClass=classifyModel(id)){
 if(tierClass==='light')return 'none';
 if(tierClass==='heavy')return /astra|fable-5\.2$|carbon/.test(id)?'pro':'ultra';
 if(/^(qwen|glm|kimi|deepseek)-|^opus-5$|^grok-4\.7$/.test(id))return 'basic';
 return 'plus';
}
// User-specified gateway aliases and metadata; not a provider availability claim.
const RETIRED_MODEL_IDS=new Set(["gemini-3-pro", "gemini-3-flash", "gemini-3.1-pro", "gemini-3.1-flash", "gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.7-flash", "gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-codex", "gpt-5.1-instant", "gpt-5.1-thinking", "gpt-5.1-codex-high", "gpt-5.1-codex-mini", "gpt-5.2", "gpt-5.2-pro", "gpt-5.3-instant", "gpt-5.4", "gpt-5.4-pro", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.5", "gpt-5.5-pro", "gpt-5.6-sol", "gpt-5.6-sol-pro", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-6-cyber", "gpt-6.2-astra-for-law", "opus-4", "sonnet-4", "opus-4.1", "sonnet-4.5", "haiku-4.5", "opus-4.5", "opus-4.6", "sonnet-4.6", "opus-4.7", "opus-4.8", "fable-5", "claude-mythos-5", "claude-mythos-5.1", "claude-mythos-5.2", "gemini-3.5-pro", "deepseek-v4.5-fast-1017", "gpt-6.1-nano", "deepseek-v4.5", "glm-5.5", "glm-5.5-flash", "glm-5.7", "grok-code-1", "grok-expert"]);
export const MODELS = Object.freeze([
  {
    "id": "gemini-3.5-flash-lite",
    "name": "Gemini 3.5 Flash-Lite",
    "family": "gemini",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-3.6-flash",
    "name": "Gemini 3.6 Flash",
    "family": "gemini",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-3.8-flash",
    "name": "Gemini 3.8 Flash",
    "family": "gemini",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-4-hydrogen",
    "name": "Gemini 4 Hydrogen",
    "family": "gemini",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-4-neon",
    "name": "Gemini 4 Neon",
    "family": "gemini",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-4-argon",
    "name": "Gemini 4 Argon",
    "family": "gemini",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gemini-carbon",
    "name": "Gemini 4 Carbon",
    "family": "gemini",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6-luna",
    "name": "GPT 6 Luna",
    "family": "gpt",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6-sol",
    "name": "GPT 6 Sol",
    "family": "gpt",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6-astra",
    "name": "GPT 6 Astra",
    "family": "gpt",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6.1-sol",
    "name": "GPT 6.1 Sol",
    "family": "gpt",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6.1-terra",
    "name": "GPT 6.1 Terra",
    "family": "gpt",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6.2-sol",
    "name": "GPT 6.2 Sol",
    "family": "gpt",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "gpt-6.2-astra",
    "name": "GPT 6.2 Astra",
    "family": "gpt",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "haiku-5.5",
    "name": "Claude Haiku 5.5",
    "family": "claude",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "sonnet-5",
    "name": "Claude Sonnet 5",
    "family": "claude",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "sonnet-5.5",
    "name": "Claude Sonnet 5.5",
    "family": "claude",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "opus-5",
    "name": "Claude Opus 5",
    "family": "claude",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "opus-5.5",
    "name": "Claude Opus 5.5",
    "family": "claude",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "fable-5.1",
    "name": "Claude Fable 5.1",
    "family": "claude",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "fable-5.2",
    "name": "Claude Fable 5.2",
    "family": "claude",
    "tierClass": "heavy",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "deepseek-flash",
    "name": "DeepSeek Flash",
    "family": "deepseek",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "deepseek-v4.1",
    "name": "DeepSeek V4.1",
    "family": "deepseek",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "deepseek-v4.1-flash-1017",
    "name": "DeepSeek V4.1 Flash 1017",
    "family": "deepseek",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "deepseek-r1",
    "name": "DeepSeek R1",
    "family": "deepseek",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "kimi-k2.7",
    "name": "Kimi K2.7",
    "family": "kimi",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "kimi-k3",
    "name": "Kimi K3",
    "family": "kimi",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "kimi-k3.1-pro",
    "name": "Kimi K3.1 Pro",
    "family": "kimi",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "kimi-k3.1-pro-highspeed",
    "name": "Kimi K3.1 Pro Highspeed",
    "family": "kimi",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "glm-5.3",
    "name": "GLM 5.3",
    "family": "glm",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "glm-5.3-flash",
    "name": "GLM 5.3 Flash",
    "family": "glm",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "glm-5.4",
    "name": "GLM 5.4",
    "family": "glm",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "grok-4.6",
    "name": "Grok 4.6",
    "family": "grok",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "grok-4.7",
    "name": "Grok 4.7",
    "family": "grok",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "qwen-3.7-flash",
    "name": "Qwen 3.7 Flash",
    "family": "qwen",
    "tierClass": "light",
    "multiplier": 1,
    "desc": "Для повседневных задач",
    "meta": "1M ctx · vision"
  },
  {
    "id": "qwen-3.8-max",
    "name": "Qwen 3.8 Max",
    "family": "qwen",
    "tierClass": "medium",
    "multiplier": 1,
    "desc": "Для сложных задач",
    "meta": "1M ctx · vision"
  }
].map(model => Object.freeze({...model, supportsReasoning: !/flash[-_]?lite/i.test(model.id), context:1000000, contextLabel:'1M ctx', vision:true, minPlan:minimumModelPlan(model.id,model.tierClass), requiredPlan:minimumModelPlan(model.id,model.tierClass), description:model.desc})));
const byId = new Map(MODELS.map(model => [model.id, model]));
const legacyById=new Map(LEGACY_MODELS.map(model=>[model.id,model]));
export const MODEL_FAMILIES = Object.freeze(['gemini', 'gpt', 'claude', 'grok', 'deepseek', 'glm', 'kimi', 'qwen']);
export const MODEL_META = '1M ctx · vision';
export const MODELS_ROUTING_PATH = 'systemConfig/models_routing';
export const CUSTOM_MODELS_LIMIT = 128;
export const MODEL_ROUTING_ENTRIES_LIMIT = MODELS.length + RETIRED_MODEL_IDS.size + CUSTOM_MODELS_LIMIT;
export const AUTO_KEY_ID = 'auto';
const PLAN_RANK = Object.freeze({none:0,lite:1,basic:2,plus:3,pro:4,ultra:5,max:6,admin:7});
const descriptions = Object.freeze([
  'Для самых сложных задач', 'Для сложной работы и повседневных задач',
  'Наиболее эффективен для более простых задач', 'Быстрее всего для кратких ответов'
]);
const basicIds = Object.freeze(MODELS.filter(model => model.minPlan === 'basic').map(model => model.id));
const liteIds = Object.freeze(MODELS.filter(model => model.minPlan !== 'pro').map(model => model.id));
export const PACKAGE_IDS=Object.freeze(['none','lite','basic','plus','pro','ultra','max']);
function plan(id,name,priceRub,windowHours,windowTokens,weekTokens){
 const allowedModels=Object.freeze(MODELS.filter(m=>PLAN_RANK[m.minPlan]<=PLAN_RANK[id]).map(m=>m.id));
 const multipliers=Object.fromEntries(MODELS.filter(m=>id==='none'&&/sonnet|hydrogen/.test(m.id)||id==='basic'&&m.tierClass!=='light'&&allowedModels.includes(m.id)||id==='pro'&&m.tierClass==='heavy').map(m=>[m.id,2]));
 const mainModels=Object.freeze(allowedModels.slice(0,4));
 return Object.freeze({id,name,priceRub,windowMs:windowHours*HOUR_MS,windowTokens,weekMs:WEEK_MS,weekTokens,allowedModels,mainModels,multipliers:Object.freeze(multipliers)});
}
export const FREE_TIER_LIMITS=Object.freeze({window12hTokens:100000,window12hMs:24*HOUR_MS,weeklyTokens:500000,weeklyMs:WEEK_MS,maxImagesPerMessage:3,maxSingleRequestTokensFree:95000,maxImagePayloadBytesFree:350*1024*3/4,maxImageBase64CharsFree:350*1024});
export const PLANS=Object.freeze({
 none:plan('none','None (Бесплатный)',0,24,100000,500000),
 lite:plan('lite','Lite',50,12,500000,5000000),
 basic:plan('basic','Basic',200,5,3000000,30000000),
 plus:plan('plus','Plus',800,5,15000000,250000000),
 pro:plan('pro','Pro',2500,3.5,50000000,1000000000),
 ultra:plan('ultra','Ultra',10000,2,500000000,10000000000),
 max:plan('max','Max',25000,2,Infinity,Infinity),
 admin:plan('admin','Admin (bypass)',0,2,Infinity,Infinity)
});
export const DEFAULT_QUICK_MODELS = Object.freeze(['sonnet-5.5', 'gemini-4-hydrogen', 'gpt-6.2-sol', 'opus-5.5']);
export const EFFORT_LEVELS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export const EFFORT_NAMES = Object.freeze({ none: 'Нет', minimal: 'Малое', low: 'Низкое', medium: 'Среднее', high: 'Высокое', xhigh: 'Больше высокого', max: 'Максимум' });
export const DEFAULT_EFFORT = 'medium';
export function normalizeEffort(value) {
  const aliases = { 'Низкий': 'low', 'Низкое': 'low', 'Средний': 'medium', 'Среднее': 'medium', 'Высокий': 'high', 'Высокое': 'high' };
  return EFFORT_LEVELS.includes(value) ? value : (Object.hasOwn(aliases, value) ? aliases[value] : undefined) ?? Object.keys(EFFORT_NAMES).find(id => EFFORT_NAMES[id] === value) ?? DEFAULT_EFFORT;
}
// Null means inherit the administrator's slots. Never eagerly persist defaults as a user override.
export function normalizeQuickModels(value, { nullable = false, catalog = MODELS } = {}) {
  if (value == null && nullable) return null;
  if (!Array.isArray(value) || value.length !== 4) throw new Error('Нужны ровно четыре быстрые модели');
  value=value.map(canonicalModelId);
  const ids = new Set(catalog.map(model => model.id));
  if (value.some(id => typeof id !== 'string' || !ids.has(id))) throw new Error('Быстрый слот ссылается на неизвестную модель');
  return [...value];
}
export const DEFAULT_MODEL = PLANS.none.mainModels[0];
// Model entitlement is separate from administrator write permissions.
// Callers must derive flags from a fresh, verified profile, not cached UI data.
export function resolveModelAccessPlan(state) {
 if(typeof state==='string')return normalizePlan(state);
 if(!state||typeof state!=='object')return 'none';
 if(isAdminProfile(state.profile??state)||state.isAdmin===true||state.adminPackage===true||state.adminBypass===true||state.bypass===true)return 'admin';
 return normalizePlan(state.plan);
}
export function hasFullModelAccess(state){return ['admin','max','ultra'].includes(resolveModelAccessPlan(state));}
export function getModelAccess(modelId,state='none',routing){
 const id=canonicalModelId(modelId),context=modelContext(routing),model=context.catalog.find(m=>m.id===id);
 if(!model)return {allowed:false,locked:true,multiplier:1};
 const plan=resolveModelAccessPlan(state);
 const allowed=availableIn(model,plan,context);
 return {allowed,locked:!allowed,multiplier:weightFor(model,plan)};
}
export function canAccessModel(modelId,state,routing){return getModelAccess(modelId,state,routing).allowed;}
export function normalizePlan(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (id==='admin (bypass)'||id==='пакет admin') return 'admin';
  if (Object.hasOwn(PLANS, id)) return id;
  return Object.hasOwn(LEGACY_PLAN_MAP, id) ? LEGACY_PLAN_MAP[id] : 'none';
}
export function getPlan(value) { return PLANS[normalizePlan(value)]; }
export function isValidModelId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(value)
    && !/^sk-/i.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
}
export function normalizeKeyId(value = AUTO_KEY_ID) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value) || ['__proto__', 'constructor', 'prototype'].includes(value)) {
    throw new Error('Некорректный ID ключа маршрутизации');
  }
  return value;
}
function plainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function createCustomModel(raw) {
  if (!plainRecord(raw) || !isValidModelId(raw.id) || byId.has(raw.id)) throw new Error('Некорректный или занятый ID своей модели');
  const allowed = ['id','name','family','minPlan','multiplier','desc','meta','supportsReasoning','tierClass'];
  if (Object.keys(raw).some(key => !allowed.includes(key))) throw new Error('Недопустимое поле своей модели');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120 || /[\u0000-\u001f]/.test(raw.name)) throw new Error('Укажите название модели до 120 символов');
  const family = raw.family ?? (MODEL_FAMILIES.find(family => raw.id.startsWith(family + '-')) ?? 'gpt');
  const minPlan = raw.minPlan ?? 'pro', multiplier = raw.multiplier ?? 1;
  if (!MODEL_FAMILIES.includes(family) || !Object.hasOwn(PLAN_RANK, minPlan) || ![1, 2].includes(multiplier)) throw new Error('Некорректное семейство, тариф или множитель');
  if(raw.tierClass!==undefined&&!['light','medium','heavy'].includes(raw.tierClass))throw new Error('Некорректный класс модели');
  if(raw.supportsReasoning!==undefined&&typeof raw.supportsReasoning!=='boolean')throw new Error('supportsReasoning должен быть boolean');
  const desc = raw.desc ?? 'Пользовательская модель';
  if (typeof desc !== 'string' || desc.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(desc)) throw new Error('Некорректное описание модели');
  if (raw.meta !== undefined && raw.meta !== MODEL_META) throw new Error('Некорректные метаданные модели');
  return { id: raw.id, name: raw.name.trim(), family, minPlan, multiplier, desc, tierClass:raw.tierClass||classifyModel(raw.id), meta: MODEL_META,...(raw.supportsReasoning===undefined?{}:{supportsReasoning:raw.supportsReasoning}) };
}
export function createDefaultModelsRouting() {
  return { models: Object.fromEntries(MODELS.map(model => [model.id, { enabled: true, keyId: AUTO_KEY_ID }])), customModels: [], quickModels: [...DEFAULT_QUICK_MODELS], updatedAt: 0 };
}
const initialRouting = createDefaultModelsRouting();
for (const row of Object.values(initialRouting.models)) Object.freeze(row);
Object.freeze(initialRouting.quickModels);
Object.freeze(initialRouting.models); Object.freeze(initialRouting.customModels);
export const DEFAULT_MODELS_ROUTING = Object.freeze(initialRouting);
export function sanitizeModelsRouting(raw = {}) {
  if (!plainRecord(raw) || Object.keys(raw).some(key => !['models', 'customModels', 'quickModels', 'updatedAt'].includes(key))) throw new Error('Некорректный документ маршрутизации моделей');
  const routes = raw.models === undefined ? {} : raw.models, custom = raw.customModels === undefined ? [] : raw.customModels, updatedAt = raw.updatedAt === undefined ? 0 : raw.updatedAt;
  if (!plainRecord(routes) || Object.keys(routes).length > MODEL_ROUTING_ENTRIES_LIMIT) throw new Error('Слишком много или неверный формат маршрутов');
  if (!Array.isArray(custom) || custom.length > CUSTOM_MODELS_LIMIT) throw new Error('Слишком много пользовательских моделей');
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new Error('Некорректное время конфигурации моделей');
  const result = createDefaultModelsRouting(), ids = new Set();
  result.updatedAt = updatedAt;
  for (const rawModel of custom) {
    const model = createCustomModel(rawModel);
    if (ids.has(model.id)) throw new Error('ID пользовательских моделей должны быть уникальными');
    ids.add(model.id); result.customModels.push(model); result.models[model.id] = { enabled: true, keyId: AUTO_KEY_ID };
  }
  for (const [rawId, route] of Object.entries(routes)) {
    const id=canonicalModelId(rawId);
    if (!isValidModelId(id) || (!byId.has(id) && !ids.has(id) && !RETIRED_MODEL_IDS.has(id))) throw new Error('Маршрут ссылается на неизвестную модель');
    if (!plainRecord(route) || Object.keys(route).some(key => !['enabled', 'keyId'].includes(key))) throw new Error('Недопустимые поля маршрута модели');
    if (route.enabled !== undefined && typeof route.enabled !== 'boolean') throw new Error('enabled должен быть boolean');
    if (RETIRED_MODEL_IDS.has(id)) continue;
    result.models[id] = { enabled: route.enabled !== false, keyId: normalizeKeyId(route.keyId) };
  }
  result.quickModels = normalizeQuickModels(Array.isArray(raw.quickModels)&&raw.quickModels.some(id=>RETIRED_MODEL_IDS.has(canonicalModelId(id)))?DEFAULT_QUICK_MODELS:raw.quickModels ?? DEFAULT_QUICK_MODELS, { catalog: [...MODELS, ...result.customModels] });
  return result;
}
function expandCustom(model) {
  return Object.freeze({ ...model, context: 1000000, contextLabel: '1M ctx', vision: true,
    requiredPlan: model.minPlan, description: model.desc });
}
function modelContext(routing) {
  const normalized = routing == null ? DEFAULT_MODELS_ROUTING : sanitizeModelsRouting(routing);
  const catalog = normalized.customModels.length ? [...MODELS, ...normalized.customModels.map(expandCustom)] : MODELS;
  return { routing: normalized, catalog };
}
function enabledIn(model, context) { return !!model && context.routing.models[model.id]?.enabled !== false; }
function availableIn(model, planId, context) {
  return enabledIn(model, context) && PLAN_RANK[model.minPlan] <= PLAN_RANK[resolveModelAccessPlan(planId)];
}
function weightFor(model, planId) {
  const normalizedPlan = resolveModelAccessPlan(planId);
  if (!model || ['ultra','max','admin'].includes(normalizedPlan)) return 1;
  return byId.has(model.id) ? getPlan(normalizedPlan).multipliers[model.id] || 1 : model.multiplier;
}
function primaryIn(planId, context) {
  const recommended = getPlan(planId).mainModels;
  const enabled = context.catalog.filter(model => availableIn(model, planId, context));
  const ordered = [...recommended.map(id => enabled.find(model => model.id === id)).filter(Boolean),
    ...enabled.filter(model => !recommended.includes(model.id))].slice(0, 4);
  return ordered.map((model, index) => ({ ...model, description: descriptions[index], multiplier: weightFor(model, planId), locked: false }));
}
export function getModelCatalog(routing) { return Object.freeze([...modelContext(routing).catalog]); }
export function canonicalModelId(id) {
 if(typeof id!=='string')return id;
 id=targetCanonicalIds.get(id)??id;
 if(id==='gemini-4-carbon')return 'gemini-carbon';
 return id.replace(/^claude-((?:fable|haiku|opus|sonnet)-[0-9])/, '$1');
}
export function getModel(id, routing) {
  id=canonicalModelId(id);
  if (routing == null) return byId.get(id) || legacyById.get(id) || null;
  return modelContext(routing).catalog.find(model => model.id === id) || legacyById.get(id) || null;
}
export function getModelRouting(id, routing) {
  id=canonicalModelId(id);
  const context = modelContext(routing), row = Object.hasOwn(context.routing.models, id) ? context.routing.models[id] : null;
  return row ? { ...row } : { enabled: false, keyId: AUTO_KEY_ID };
}
export function isModelEnabled(id, routing) {
  id=canonicalModelId(id);
  const context = modelContext(routing);
  return enabledIn(context.catalog.find(model => model.id === id), context);
}
export function getModelKeyId(id, routing) { return getModelRouting(id, routing).keyId; }
export function isModelAvailable(id, planId, routing) {
  id=canonicalModelId(id);
  return getModelAccess(id,planId,routing).allowed;
}
export function modelMultiplier(id, planId = 'basic', routing) { return weightFor(getModel(id, routing), planId); }
export function getEnabledModels(routing) {
  const context = modelContext(routing); return context.catalog.filter(model => enabledIn(model, context));
}
export function getMainModels(planId, routing) { return primaryIn(planId, modelContext(routing)); }
export function getOtherModels(planId, routing) {
  const context = modelContext(routing), primary = new Set(primaryIn(planId, context).map(model => model.id));
  return context.catalog.filter(model => enabledIn(model, context) && !primary.has(model.id)).map(model => ({ ...model,
    locked: !availableIn(model, planId, context), multiplier: weightFor(model, planId) }));
}
export function defaultModelForPlan(planId, routing) { return getMainModels(planId, routing)[0]?.id ?? null; }
export function normalizeModel(value, planId, routing) {
  const id = canonicalModelId(typeof value === 'string' ? value.trim() : ''), context = modelContext(routing);
  const model = context.catalog.find(item => item.id === id);
  if (enabledIn(model, context) && (planId === undefined || availableIn(model, planId, context))) return id;
  return primaryIn(planId, context)[0]?.id ?? null;
}
export function filterModels({ routing, family = 'all', query = '', planId = 'basic', enabledOnly = true, includeLocked = true } = {}) {
  if (family !== 'all' && family !== 'other' && !MODEL_FAMILIES.includes(family)) throw new Error('Неизвестное семейство моделей');
  const context = modelContext(routing), needle = String(query).trim().toLocaleLowerCase();
  return context.catalog.filter(model => (!enabledOnly || enabledIn(model, context)) && (family === 'all' || (family === 'other' ? !['gemini', 'gpt', 'claude'].includes(model.family) : model.family === family))
    && (includeLocked || availableIn(model, planId, context)) && (!needle || `${model.name} ${model.id}`.toLocaleLowerCase().includes(needle)))
    .map(model => ({ ...model, enabled: enabledIn(model, context), locked: !availableIn(model, planId, context), multiplier: weightFor(model, planId) }));
}

export function normalizeBaseUrl(value = DEFAULT_BASE_URL) {
  if (typeof value !== 'string') throw new TypeError('Base URL должен быть строкой');
  const url = new URL(value.trim() || DEFAULT_BASE_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Нужен HTTPS Base URL без пароля, query и fragment');
  }
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  url.pathname = path;
  return url.href.replace(/\/+$/, '');
}
export function chatEndpoint(baseUrl) { return `${normalizeBaseUrl(baseUrl)}/chat/completions`; }

export const USAGE_FIELDS = Object.freeze([
  'windowUsed', 'weekUsed', 'windowStartedAt', 'windowResetAt', 'weekStartedAt', 'weekResetAt', 'updatedAt'
]);
function nonnegativeInteger(value) { return Number.isSafeInteger(value) && value >= 0; }
export function normalizeUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!USAGE_FIELDS.every(key => nonnegativeInteger(value[key]))) return null;
  if (value.windowResetAt <= value.windowStartedAt || value.weekResetAt <= value.weekStartedAt) return null;
  return Object.fromEntries(USAGE_FIELDS.map(key => [key, value[key]]));
}
function validNow(now) {
  if (!nonnegativeInteger(now) || now > Number.MAX_SAFE_INTEGER - WEEK_MS) throw new Error('Некорректное время');
  return now;
}
export function createUsage(planId, now = Date.now()) {
  validNow(now); const policy = getPlan(planId);
  return { windowUsed: 0, weekUsed: 0, windowStartedAt: now, windowResetAt: now + policy.windowMs,
    weekStartedAt: now, weekResetAt: now + policy.weekMs, updatedAt: now };
}
// Pure cache operation, not authorization and not trusted billing.
export function resetExpiredUsage(value, planId, now = Date.now()) {
  validNow(now); const policy = getPlan(planId), usage = normalizeUsage(value);
  if (!usage) return createUsage(planId, now);
  for (const [prefix, period] of [['window', policy.windowMs], ['week', policy.weekMs]]) {
    if (usage[`${prefix}ResetAt`] - usage[`${prefix}StartedAt`] !== period) {
      const resetAt = usage[`${prefix}StartedAt`] + period;
      if (!Number.isSafeInteger(resetAt)) throw new Error('Интервал учёта вне допустимого диапазона');
      usage[`${prefix}ResetAt`] = resetAt;
    }
    if (now >= usage[`${prefix}ResetAt`]) {
      const start = usage[`${prefix}ResetAt`] + Math.floor((now - usage[`${prefix}ResetAt`]) / period) * period;
      usage[`${prefix}StartedAt`] = start; usage[`${prefix}ResetAt`] = start + period;
      usage[prefix === 'window' ? 'windowUsed' : 'weekUsed'] = 0;
    }
  }
  usage.updatedAt = Math.max(usage.updatedAt, now);
  return usage;
}
export function quotaStatus(value, planId, now = Date.now()) {
  const policy = getPlan(planId), usage = resetExpiredUsage(value, planId, now);
  if(['admin','max'].includes(normalizePlan(planId)))return {usage,unlimited:true,windowRemaining:Infinity,weekRemaining:Infinity,blocked:false,windowResetInMs:0,weekResetInMs:0,nextAllowedAt:now,retryInMs:0};
  const windowRemaining = Math.max(0, policy.windowTokens - usage.windowUsed);
  const weekRemaining = Math.max(0, policy.weekTokens - usage.weekUsed);
  const nextAllowedAt = Math.max(windowRemaining ? now : usage.windowResetAt, weekRemaining ? now : usage.weekResetAt);
  return { usage, windowRemaining, weekRemaining, blocked: !windowRemaining || !weekRemaining,
    windowResetInMs: Math.max(0, usage.windowResetAt - now), weekResetInMs: Math.max(0, usage.weekResetAt - now),
    nextAllowedAt, retryInMs: Math.max(0, nextAllowedAt - now) };
}

// Disabled/deleted slots get an enabled fallback; plan locks remain visible and cannot grant access.
export function resolveQuickModels(userSlots, routing) {
  const context = modelContext(routing), enabled = context.catalog.filter(model => enabledIn(model, context));
  let requested;
  try { requested = normalizeQuickModels(userSlots, { nullable: true, catalog: context.catalog }); } catch { requested = null; }
  requested ??= context.routing.quickModels;
  const used = new Set();
  return requested.map(id => {
    const model = enabled.find(item => item.id === id) ?? enabled.find(item => !used.has(item.id)) ?? enabled[0];
    if (model) used.add(model.id);
    return model?.id ?? null;
  });
}

export function modelSupportsReasoning(model,routing){const spec=typeof model==='object'?model:getModel(model,routing);const id=typeof model==='string'?model:spec?.id||'';return spec?.supportsReasoning!==false&&!/flash[-_]?lite/i.test(id);}
