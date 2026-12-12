(() => {
  const nonce = location.hash.slice(1);
  function instrument(nonce) {
    let count=0;
    const stringify=value=>{try{return typeof value==='string'?value:JSON.stringify(value,(_key,v)=>typeof v==='bigint'?String(v):v);}catch{return String(value);}};
    const send=(level,values)=>{if(count++>=200)return;try{parent.postMessage({type:'klee-console',nonce,level,text:values.map(stringify).join(' ').slice(0,2000)},'*');}catch{}};
    for(const level of ['log','warn','error']){const original=console[level].bind(console);console[level]=(...args)=>{send(level,args);original(...args);};}
    window.addEventListener('error',e=>send('error',[e.message+' · '+e.lineno+':'+e.colno]));
    window.addEventListener('unhandledrejection',e=>{send('error',['Unhandled rejection',e.reason?.message||e.reason]);e.preventDefault();});
  }
  const handler = event => {
    if (event.source !== parent || event.data?.type !== 'fed-artifact' || event.data.nonce !== nonce || typeof event.data.html !== 'string' || event.data.html.length>400000) return;
    window.removeEventListener('message', handler);
    const documentCopy = new DOMParser().parseFromString(event.data.html, 'text/html');
    documentCopy.querySelectorAll('base,meta[http-equiv],iframe,object,embed').forEach(node => node.remove());
    const policy = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
    const bootstrap='<script>('+instrument.toString()+')('+JSON.stringify(nonce)+');<\/script>';
    document.open();
    document.write('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">'+bootstrap+'</head><body>' + documentCopy.head.innerHTML + documentCopy.body.innerHTML + '</body></html>');
    document.close();
  };
  window.addEventListener('message', handler);
})();
