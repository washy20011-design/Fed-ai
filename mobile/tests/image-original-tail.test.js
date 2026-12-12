import test from 'node:test';
import assert from 'node:assert/strict';
import {validImageDataUrl,imageDataBlob} from '../www/js/vision-data.js';
test('Original JPEG accepts vendor metadata after EOI without changing bytes',async()=>{
 const bytes=new Uint8Array(256);bytes.set([255,216,255,225]);bytes.set([255,217],180);bytes.set(new TextEncoder().encode('SEFT'),252);
 const url='data:image/jpeg;base64,'+Buffer.from(bytes).toString('base64');
 assert.equal(validImageDataUrl(url),true);
 assert.deepEqual(new Uint8Array(await imageDataBlob(url).arrayBuffer()),bytes);
 bytes[181]=0;assert.equal(validImageDataUrl('data:image/jpeg;base64,'+Buffer.from(bytes).toString('base64')),false);
});
