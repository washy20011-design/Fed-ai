import { build } from 'vite';
const result = await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    write: false,
    target: 'es2020',
    minify: false,
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      input: ['www/js/firebase.js', 'www/js/db.js', 'www/js/vault.js', 'www/js/android.js', 'www/js/sse.js', 'www/js/llm.js', 'www/js/key-pool.js', 'www/js/files.js'],
      output: { format: 'es' }
    }
  }
});
const outputs = (Array.isArray(result) ? result : [result]).flatMap(item => item.output || []);
console.log('Core bundled successfully:', outputs.filter(item => item.type === 'chunk').length, 'chunks. This is NOT a full application build.');
