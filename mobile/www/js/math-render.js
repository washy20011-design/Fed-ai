// Lazy, local KaTeX/CSS/fonts. The Markdown lexer already protected formulas.
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {MAX_MATH_LENGTH,mathFallback} from './math-tokens.js';
const jobs=new WeakMap();
export function renderMath(container){
 const nodes=[...container.querySelectorAll('[data-klee-math]')].slice(0,128),job={index:0,rendered:0};
 jobs.set(container,job);
 function batch(){
  if(jobs.get(container)!==job)return;
  let work=0;
  while(job.index<nodes.length&&work<4){
   const node=nodes[job.index++];
   if(!container.contains(node)||node.dataset.mathRendered==='true'||node.closest('pre,code,button,textarea,.klee-quiz-card'))continue;
   const formula=node.getAttribute('data-klee-math')||'';
   if(!formula.trim()||formula.length>MAX_MATH_LENGTH)continue;
   work++;job.rendered++;
   try{
    const html=katex.renderToString(formula,{displayMode:node.dataset.mathDisplay==='true',throwOnError:false,trust:false,strict:'ignore',maxExpand:200,maxSize:20,output:'htmlAndMathml'});
    if(html.includes('class="katex-error"'))node.textContent=mathFallback(formula);
    else node.innerHTML=html;
   }catch{node.textContent=mathFallback(formula);}
   node.dataset.mathRendered='true';
  }
  if(job.index<nodes.length&&container.isConnected)requestAnimationFrame(batch);
  else if(jobs.get(container)===job)jobs.delete(container);
 }
 batch();return job.rendered;
}
