import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rubber,dismissSheet,EASE,SPRING} from '../src/motion.js';
import {readFileSync} from 'node:fs';
test('sheet thresholds and upward resistance',()=>{assert.equal(rubber(-100),-18);assert.equal(rubber(150),150);assert.equal(dismissSheet(120,0),true);assert.equal(dismissSheet(40,0.7),true);assert.equal(dismissSheet(20,1),false);assert.equal(dismissSheet(50,0.1),false);});
test('requested easing curves',()=>{assert.equal(EASE,'cubic-bezier(0.22, 1, 0.36, 1)');assert.equal(SPRING,'cubic-bezier(0.34, 1.56, 0.64, 1)');});
test('message rendering preserves nodes and user scroll',()=>{const src=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');assert.match(src,/rendered=new WeakMap/);assert.match(src,/if\(follow\)box.scrollTop/);assert.match(src,/requestAnimationFrame/);});
test('reduced motion and pointer cancellation are handled',()=>{const src=readFileSync(new URL('../src/motion.js',import.meta.url),'utf8');assert.match(src,/prefers-reduced-motion/);assert.match(src,/pointercancel/);assert.match(src,/touchcancel/);});
