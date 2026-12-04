import {initializeTestEnvironment,assertFails,assertSucceeds} from '@firebase/rules-unit-testing';
import {doc,setDoc,getDoc,updateDoc,deleteDoc,writeBatch} from 'firebase/firestore';
import {readFileSync} from 'node:fs';
const env=await initializeTestEnvironment({projectId:'fed-ai-rules-test',firestore:{rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
try{
 await env.withSecurityRulesDisabled(async ctx=>{const db=ctx.firestore();await setDoc(doc(db,'users/admin'),{role:'admin',email:'admin@example.test'});await setDoc(doc(db,'users/alice'),{name:'Alice',plan:'basic',balance:0});await setDoc(doc(db,'users/blocked'),{disabled:true});await setDoc(doc(db,'users/alice/settings/keyPool'),{entries:[{key:'test-secret'}]});});
 const alice=env.authenticatedContext('alice').firestore(),bob=env.authenticatedContext('bob').firestore(),admin=env.authenticatedContext('admin').firestore(),blocked=env.authenticatedContext('blocked').firestore();
 await assertFails(updateDoc(doc(alice,'users/alice'),{role:'admin'}));
 await assertFails(updateDoc(doc(alice,'users/alice'),{balance:100000}));
 await assertFails(setDoc(doc(bob,'users/bob'),{plan:'admin',role:'admin'}));
 await assertSucceeds(updateDoc(doc(alice,'users/alice'),{name:'New name'}));
 await assertFails(getDoc(doc(bob,'users/alice/chats/private')));
 await assertFails(setDoc(doc(blocked,'users/blocked/chats/x'),{title:'x'}));
 await assertSucceeds(updateDoc(doc(admin,'users/alice'),{role:'admin',balance:10,tokenLimit:1000}));
 await assertFails(getDoc(doc(admin,'users/alice/settings/keyPool')));
 await assertSucceeds(setDoc(doc(admin,'systemModels/test'),{name:'test',enabled:true}));
 await assertSucceeds(setDoc(doc(admin,'adminAudit/test'),{actor:'admin',action:'test'}));
 await assertFails(updateDoc(doc(admin,'adminAudit/test'),{action:'rewrite'}));
 await assertFails(deleteDoc(doc(admin,'adminAudit/test')));
 await assertFails(setDoc(doc(bob,'paymentRequests/invalid'),{uid:'alice',status:'approved',plan:'pro'}));
 await assertSucceeds(setDoc(doc(bob,'users/bob'),{plan:'basic',name:'Bob'}));
 await assertSucceeds(setDoc(doc(bob,'paymentRequests/valid'),{uid:'bob',status:'pending',plan:'plus',createdAt:'test'}));
 await env.withSecurityRulesDisabled(async ctx=>{await setDoc(doc(ctx.firestore(),'promoCodes/HELLO'),{enabled:true,credit:50,uses:0,maxUses:1});});
 const batch=writeBatch(bob);batch.update(doc(bob,'promoCodes/HELLO'),{uses:1});batch.set(doc(bob,'users/bob/redemptions/HELLO'),{code:'HELLO',uid:'bob',credit:50,createdAt:'test'});batch.update(doc(bob,'users/bob'),{balance:50,lastPromoCode:'HELLO',updatedAt:'test'});await assertSucceeds(batch.commit());
 await assertFails(updateDoc(doc(bob,'users/bob'),{balance:100,lastPromoCode:'HELLO'}));
 await assertFails(updateDoc(doc(bob,'promoCodes/HELLO'),{uses:0}));
 console.log('Firestore rules integration checks passed, including atomic promo redemption.');
}finally{await env.cleanup();}
