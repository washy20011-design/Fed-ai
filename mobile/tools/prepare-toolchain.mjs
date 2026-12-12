import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Capacitor CLI 6's only tar call expects a synthetic default export.
// tar 8 fixes security advisories but exports a named CJS API. Keep the runtime
// on Capacitor 6, and make this build-tool import interoperable, reproducibly.
const require = createRequire(import.meta.url);
let cli;
try { cli = require.resolve('@capacitor/cli/package.json'); }
catch (error) { if (error.code === 'MODULE_NOT_FOUND') process.exit(0); throw error; }
const pkg = JSON.parse(await readFile(cli, 'utf8'));
if (pkg.version !== '6.2.4') throw new Error('Review tar interop before changing Capacitor CLI version');
const target = path.join(path.dirname(cli), 'dist/util/template.js');
const before = 'const tar_1 = tslib_1.__importDefault(require("tar"));';
const after = 'const tar_1 = { default: require("tar") };';
const text = await readFile(target, 'utf8');
if (text.includes(before)) await writeFile(target, text.replace(before, after));
else if (!text.includes(after)) throw new Error('Unexpected Capacitor template loader; patch not applied');
const tar = require('tar');
if (typeof tar.extract !== 'function') throw new Error('tar.extract is unavailable');
console.log('Capacitor CLI 6 / patched tar 8 named-export interop ready');
