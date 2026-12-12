import {isAdminProfile,normalizePlan} from './config.js';
// UI visibility only, not server authorization. Cached/unverified entitlements
// and the currently previewed quota plan never authorize provider metrics.
export function canViewApiMetrics(snapshot,uid){
 const profile=snapshot?.profile;
 return snapshot?.profileVerified===true&&typeof snapshot.user?.uid==='string'&&(!uid||snapshot.user.uid===uid)&&!!profile&&profile.disabled!==true&&(isAdminProfile(profile)||normalizePlan(profile.plan)==='admin');
}
