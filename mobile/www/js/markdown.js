import {Marked} from 'marked';
import {mathTokenAt,mathStart,mathPlaceholder} from './math-tokens.js';
// Isolated instance: code, escaped characters, links and tables retain GFM semantics.
const markdown=new Marked({gfm:true,breaks:true,async:false});
markdown.use({tokenizer:{del(){return undefined;}},extensions:[{
 name:'del',level:'inline',
 start(src){return src.indexOf('~~');},
 tokenizer(src,tokens){
  if(tokens.at(-1)?.raw?.endsWith('~'))return undefined;
  const match=/^~~(?!~)(.+?)(?<!~)~~(?!~)/.exec(src);
  if(!match)return undefined;
  return {type:'del',raw:match[0],text:match[1],tokens:this.lexer.inlineTokens(match[1])};
 }
}]});
// Lexer tokens are placeholders captured BEFORE Marked can escape backslashes.
// Code/fenced-code tokens consume their complete source, so their contents stay literal.
markdown.use({extensions:[{
 name:'kleeMathBlock',level:'block',
 tokenizer(src){const token=mathTokenAt(src,{block:true});return token?{type:'kleeMathBlock',...token}:undefined;},
 renderer(token){return mathPlaceholder(token)+'\n';}
},{
 name:'kleeMathInline',level:'inline',start:mathStart,
 tokenizer(src){if(this.lexer.state.inRawBlock)return undefined;const token=mathTokenAt(src);return token?{type:'kleeMathInline',...token}:undefined;},
 renderer:mathPlaceholder
}]});
export function parseMarkdown(text){return markdown.parse(String(text??''));}
