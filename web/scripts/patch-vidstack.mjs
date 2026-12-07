// Expose Vidstack's own scope factory for the custom provider. Never share the player's
// scope: Vidstack disposes a provider scope on replacement, which would destroy the UI.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
const root = new URL('../node_modules/@vidstack/react/', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (pkg.version !== '1.15.7') throw new Error('Review Fusion provider-scope export for this Vidstack version');
let changed = false;
const edits = [];
for (const variant of ['dev', 'prod']) {
  const file = new URL(`${variant}/vidstack.js`, root);
  const code = readFileSync(file, 'utf8');
  if (code.includes('createScope as createFusionProviderScope')) continue;
  const imports = [...code.matchAll(/import \{([^}]+)\} from "(\.\/chunks\/[^"]+)";/g)];
  const core = imports.filter(match => /\buseReactScope\b/.test(match[1]));
  if (core.length !== 1 || !readFileSync(new URL(`${variant}/${core[0][2]}`, root), 'utf8').includes('function createScope()'))
    throw new Error('Vidstack provider-scope export no longer matches');
  edits.push([file, `${code}\nexport { createScope as createFusionProviderScope } from "${core[0][2]}";\n`]);
}
const types = new URL('index.d.ts', root), declaration = '\nexport declare function createFusionProviderScope(): import("./types/vidstack-instances").Scope;\n';
const content = readFileSync(types, 'utf8');
if (!content.includes('function createFusionProviderScope()')) edits.push([types, content + declaration]);
for (const [file, code] of edits) { writeFileSync(file, code); changed = true; }
if (changed) {
  try { renameSync(new URL('../../.vite', root), new URL(`../../.vite-pre-scope-${Date.now()}`, root)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
