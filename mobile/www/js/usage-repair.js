import {normalizeUsage,createUsage} from './config.js';
// Repair only a missing weekly window, never a valid exhausted counter.
export function initializeWeeklyUsage(value,plan,now=Date.now()){
 if(normalizeUsage(value))return value;
 if(!value||typeof value!=='object')return createUsage(plan,now);
 const fresh=createUsage(plan,now),result={...value};
 if(!Number.isSafeInteger(value.weekStartedAt)||!Number.isSafeInteger(value.weekResetAt)||value.weekResetAt<=value.weekStartedAt){result.weekStartedAt=fresh.weekStartedAt;result.weekResetAt=fresh.weekResetAt;result.weekUsed=0;}
 result.updatedAt=Number.isSafeInteger(result.updatedAt)?result.updatedAt:now;
 return normalizeUsage(result)||fresh;
}
