// check_ui.mjs — validate the AIMail UI wiring (dev helper, not shipped).
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('./web/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('./web/app.js', import.meta.url), 'utf8');

const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const refs = [...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);
const missing = refs.filter((r) => !ids.includes(r));

console.log('element ids:', ids.length);
console.log('js refs:', refs.length);
console.log('missing:', missing.length ? missing : 'none');
process.exit(missing.length ? 1 : 0);
