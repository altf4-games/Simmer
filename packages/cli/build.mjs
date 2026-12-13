/* global URL, console */
// Bundles the CLI and its workspace packages into one file for npm. Runtime deps stay external.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith('@simmer/'));

await build({
  entryPoints: [new URL('./src/bin.ts', import.meta.url).pathname],
  outfile: new URL('./dist/simmer.mjs', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  conditions: ['source'],
  external: [...external, 'zod'],
  legalComments: 'linked',
  logLevel: 'warning',
});
console.log('built dist/simmer.mjs');
