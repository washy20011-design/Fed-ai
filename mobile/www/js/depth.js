export const DEPTH_LEVELS=Object.freeze(['min','low','medium','high','xhigh','ultra']);
export function normalizeDepth(value){return DEPTH_LEVELS.includes(String(value||'').toLowerCase())?String(value).toLowerCase():'min';}
export function depthFromEffort(value){return ({none:'min',minimal:'min',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'ultra'})[value]||'min';}
export function depthPolicy(value){const depth=normalizeDepth(value);return {depth,effort:({low:'low',medium:'medium',high:'high',xhigh:'xhigh',ultra:'high'})[depth],maxTokens:({min:768,low:1500,medium:2200,high:3000,xhigh:4000,ultra:6000})[depth]};}

// Depth still controls output size on models without a reasoning API parameter.
export function effortForCapability(effort,model){return model?.supportsReasoning===false?undefined:effort;}
