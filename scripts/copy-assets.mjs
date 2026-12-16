// Copy node icons and codex files next to the compiled nodes (n8n loads them from dist/).
import { cpSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
(function walk(rel) {
  for (const f of readdirSync(join(root, rel))) {
    const r = join(rel, f);
    if (statSync(join(root, r)).isDirectory()) walk(r);
    else if (/\.(svg|png|json)$/.test(f)) cpSync(join(root, r), join(root, 'dist', r));
  }
})('nodes');
console.log('assets copied');
