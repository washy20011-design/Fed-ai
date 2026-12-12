import { Deflate, Inflate } from 'fflate';

// A bounded streaming JavaScript fallback keeps script-src 'self' free of eval/WASM exceptions.
function codec(compress) {
  return class {
    constructor(format) {
      if (format !== 'deflate-raw') throw new TypeError('Unsupported compression format');
      let stream;
      const transform = new TransformStream({
        start(controller) {
          const callback = (chunk) => { if (chunk.length) controller.enqueue(chunk); };
          stream = compress ? new Deflate({ level: 6 }, callback) : new Inflate(callback);
        },
        transform(chunk) { stream.push(chunk, false); },
        flush() { stream.push(new Uint8Array(), true); }
      });
      this.readable = transform.readable; this.writable = transform.writable;
    }
  };
}
export const ZipCompressionStream = codec(true);
export const ZipDecompressionStream = codec(false);
