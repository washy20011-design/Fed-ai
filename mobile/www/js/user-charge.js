export function validateUserCharge(value){
 if(!value||value.billingVersion!==3||!['simple','reasoning','coding'].includes(value.taskLevel)||!['light','medium','heavy'].includes(value.tierClass)||![1,2].includes(value.planMultiplier))throw new Error('Некорректная тарификация v3');
 for(const k of ['photoCount','photoTokens','taskTokens','userChargedTokens'])if(!Number.isSafeInteger(value[k])||value[k]<0)throw new Error('Некорректная стоимость '+k);
 if(value.photoTokens!==value.photoCount*15000||value.userChargedTokens!==Math.round((value.photoTokens+value.taskTokens)*value.planMultiplier))throw new Error('Стоимость не совпадает с формулой');
 const ranges={simple:{light:[1000,5000],medium:[3000,10000],heavy:[7000,20000]},reasoning:{light:[5000,20000],medium:[10000,30000],heavy:[20000,50000]}};
 const range=value.taskLevel==='coding'?[50000,Number.MAX_SAFE_INTEGER]:ranges[value.taskLevel][value.tierClass];
 if(value.taskTokens<range[0]||value.taskTokens>range[1])throw new Error('Стоимость вне диапазона');
 return value.userChargedTokens;
}
