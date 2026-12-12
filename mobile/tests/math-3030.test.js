import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMarkdown} from '../www/js/markdown.js';
import {mathTokenAt,mathFallback,MAX_MATH_LENGTH} from '../www/js/math-tokens.js';
const count=html=>(html.match(/data-klee-math=/g)||[]).length;
test('3030 all four delimiter forms become protected lexer placeholders before escaping/emphasis',()=>{
 const input=String.raw`До \[ \angle ABC = \angle ACB \Rightarrow AB = AC \] и \(DF=DE\), $$x_1^2=4$$, $a_b+c$.`;
 const html=parseMarkdown(input);assert.equal(count(html),4);assert.equal((html.match(/data-math-display="true"/g)||[]).length,2);assert.ok(html.includes('∠ ABC = ∠ ACB ⇒ AB = AC'));assert.ok(html.includes('data-klee-math="DF=DE"'));assert.ok(!html.includes('<em>'));assert.ok(!html.includes('((DF=DE))'));
});
test('3030 display math supports multiline, Markdown tables, lists and inline neighbors without phantom line breaks',()=>{
 assert.equal(count(parseMarkdown(String.raw`\[
\frac{a}{b} = \sqrt{x}
\]`)),1);
 const html=parseMarkdown('Текст $x+1$ после.');assert.equal(count(html),1);assert.ok(!html.includes('<br>'));
 assert.equal(count(parseMarkdown('| Формула |\n|---|\n| $x^2$ |')),1);assert.equal(count(parseMarkdown('- '+String.raw`\(x=1\)`)),1);
});
test('3030 code spans, multiple backticks, fenced tilde/backtick and indented code remain literal',()=>{
 for(const text of ['`$x+1$`','``'+String.raw`\(DF=DE\)`+'``','```tex\n'+String.raw`\[\angle ABC\]`+'\n```','~~~tex\n$$x=1$$\n~~~','    $x+1$',String.raw`<code>\(literal\)</code>`]){const html=parseMarkdown(text);assert.equal(count(html),0,text);assert.ok(html.includes('<code'));}
});
test('3030 currency, escaped dollar, links and ordinary square brackets retain Markdown semantics',()=>{
 for(const text of ['$50','$50$','$ 50$','$50 и $60','$50/month и $60/year','Стоимость $50 USD, затем $60 USD',String.raw`\$x+1\$`,'[обычная ссылка](https://example.test/$x$)','[просто текст]'])assert.equal(count(parseMarkdown(text)),0,text);
 const combined=parseMarkdown('Цена $50 и $60; код `'+String.raw`\(literal\) $x^2$`+'`.');assert.equal(count(combined),0);assert.ok(combined.includes('$60'));assert.ok(combined.includes('<code>'));
 assert.equal(count(parseMarkdown('$2x+1$')),1);assert.equal(count(parseMarkdown('$x=50$')),1);
 assert.ok(parseMarkdown('[текст](https://example.test)').includes('<a href='));
});
test('3030 degraded geometry brackets and exact doubled equation parentheses are repaired conservatively',()=>{
 assert.equal(count(parseMarkdown(String.raw`[ \angle ABC \perp DE \Rightarrow AB \parallel CD ]`)),1);assert.equal(count(parseMarkdown('((DF=DE))')),1);assert.equal(count(parseMarkdown('((обычное примечание))')),0);assert.equal(count(parseMarkdown(String.raw`[\angle ABC](https://example.test)`)),0);
});
test('3030 lightweight fallback converts basic commands without retaining delimiters or HTML injection',()=>{
 const text=mathFallback(String.raw`\angle \Rightarrow \perp \parallel \triangle \cdot \neq \leq \geq \sqrt{x} \frac{a}{b}`);for(const symbol of ['∠','⇒','⊥','∥','△','·','≠','≤','≥','√(x)','a/b'])assert.ok(text.includes(symbol),symbol);
 const html=parseMarkdown(String.raw`\(<img src=x onerror="alert(1)">\)`);assert.ok(!html.includes('<img'));assert.ok(html.includes('&lt;img'));assert.equal(count(html),1);
});
test('3030 incomplete, empty and oversized formulas do not create invalid tokens or throw',()=>{
 for(const source of [String.raw`\(unclosed`,String.raw`\[unclosed`,'$$','$$$$','$ $'])assert.equal(mathTokenAt(source),null,source);
 assert.equal(mathTokenAt('$$'+'x'.repeat(MAX_MATH_LENGTH+1)+'$$'),null);assert.doesNotThrow(()=>parseMarkdown('$'.repeat(20000)));
});
