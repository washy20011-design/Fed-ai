import { defineConfig } from 'vite';
export default defineConfig({
  root: 'www',
  server: { host: '0.0.0.0', allowedHosts: true },
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'es2020',
    rollupOptions: { output: {
      assetFileNames: asset => asset.name?.endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]'
    } }
  }
});
