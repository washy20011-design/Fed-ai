import { copyFile, mkdir } from 'node:fs/promises';
await mkdir(new URL('../www/public/vendor/', import.meta.url), { recursive: true });
await copyFile(new URL('../node_modules/mermaid/dist/mermaid.min.js', import.meta.url), new URL('../www/public/vendor/mermaid.min.js', import.meta.url));
await copyFile(new URL('../node_modules/mermaid/LICENSE', import.meta.url), new URL('../www/public/vendor/MERMAID-LICENSE.txt', import.meta.url));
