// Lightweight lexer placeholders. Formula bodies never enter Markdown's escape/emphasis parser.
export const MAX_MATH_LENGTH=8000;
const geometry=/\\(?:angle|Rightarrow|perp|parallel|triangle|cdot|neq|leq|geq|sqrt|frac)\b/;
const escaped=(text,index)=>{let slashes=0;while(index>0&&text[--index]==='\\')slashes++;return slashes%2===1;};
function closing(src,delimiter,from){let at=src.indexOf(delimiter,from);while(at>=0&&escaped(src,at))at=src.indexOf(delimiter,at+delimiter.length);return at;}
export function mathTokenAt(src,{block=false}={}){
 let open='',close='',display=false,legacy=false;
 if(src.startsWith('$$')){open=close='$$';display=true;}
 else if(src.startsWith('\\[')){open='\\[';close='\\]';display=true;}
 else if(!block&&src.startsWith('\\(')){open='\\(';close='\\)';}
 else if(!block&&src[0]==='$'&&src[1]!=='$'&&!/\s/.test(src[1]||' ')){open=close='$';}
 else if(src[0]==='['){open='[';close=']';display=true;legacy=true;}
 else if(!block&&src.startsWith('((')){open='((';close='))';legacy=true;}
 else return null;
 const end=closing(src,close,open.length);if(end<0)return null;
 const text=src.slice(open.length,end),raw=src.slice(0,end+close.length);
 if(!text.trim()||text.length>MAX_MATH_LENGTH||(!display&&/[\r\n]/.test(text)))return null;
 if(open==='$'){
  if(text.includes('`'))return null;
  if(/^\d/.test(text)&&/[A-Za-zА-Яа-яЁё]{2,}/.test(text.replace(/\\[A-Za-z]+/g,'')))return null;
  if(src[end+1]==='$'||/^\s/.test(text)||/^[\d\s.,+\-€£¥₽%]+$/.test(text)||/^\d/.test(text)&&!/[\\=^_+*/<>]/.test(text))return null;
 }
 if(legacy&&open==='['&&(!geometry.test(text)||/^[([]/.test(src.slice(raw.length))))return null;
 if(legacy&&open==='(('&&(!/^[A-Za-z\d\s=+*/^_.,<>≤≥≠∠⊥∥-]+$/.test(text)||!text.includes('=')))return null;
 if(block){const rest=src.slice(raw.length).split('\n',1)[0];if(rest.trim())return null;}
 return {raw,text:text.trim(),display};
}
export function mathStart(src){const match=/\\[[(]|\$|\[(?=\s*\\(?:angle|Rightarrow|perp|parallel|triangle|frac|sqrt|cdot|neq|leq|geq)\b)|\(\((?=[A-Za-z\d])/.exec(src);return match?.index??-1;}
export function mathFallback(text){
 let out=String(text);
 for(let i=0;i<4;i++){const next=out.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,(_,a,b)=>{const part=x=>/^[A-Za-z0-9]+$/.test(x)?x:'('+x+')';return part(a)+'/'+part(b);}).replace(/\\sqrt\s*\{([^{}]*)\}/g,'√($1)');if(next===out)break;out=next;}
 const symbols={angle:'∠',Rightarrow:'⇒',rightarrow:'→',Leftarrow:'⇐',perp:'⊥',parallel:'∥',triangle:'△',cdot:'·',neq:'≠',leq:'≤',geq:'≥',sqrt:'√',times:'×',infty:'∞',alpha:'α',beta:'β',gamma:'γ',theta:'θ',pi:'π',quad:' ',qquad:' ',left:'',right:''};
 out=out.replace(/\\([A-Za-z]+)\b/g,(raw,name)=>Object.hasOwn(symbols,name)?symbols[name]:raw).replace(/\\(?:text|mathrm|mathbf)\s*\{([^{}]*)\}/g,'$1').replace(/\\[,;! ]/g,' ');
 return out;
}
export function escapeMathHtml(value){return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');}
export function mathPlaceholder(token){
 const content=escapeMathHtml(mathFallback(token.text));
 return '<span class="klee-math'+(token.display?' klee-math-block':' klee-math-inline')+'" data-klee-math="'+escapeMathHtml(token.text)+'" data-math-display="'+String(token.display)+'">'+content+'</span>';
}
