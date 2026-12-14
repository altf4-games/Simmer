/* global URL, console */
// Bundles the CLI and its workspace packages into one file for npm. Runtime deps stay external.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies);

await build({
  entryPoints: [new URL('./src/bin.ts', import.meta.url).pathname],
  outfile: new URL('./dist/simmer.mjs', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  conditions: ['source'],
  external,
  legalComments: 'linked',
  logLevel: 'warning',
});
console.log('built dist/simmer.mjs');

// The npm page shows the package's own README: copy the repo's, with relative links made absolute
// so images and docs resolve on npmjs.com.
const BLOB = 'https://github.com/altf4-games/Simmer/blob/main/';
const RAW = 'https://raw.githubusercontent.com/altf4-games/Simmer/main/';
const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
  .replace(/src="(?!https?:)([^"]+)"/g, (_, p) => `src="${RAW}${p}"`)
  .replace(/href="(?!https?:|#)([^"]+)"/g, (_, p) => `href="${BLOB}${p}"`)
  .replace(/\]\((?!https?:|#)([^)]+)\)/g, (_, p) => `](${BLOB}${p})`);
writeFileSync(new URL('./README.md', import.meta.url), readme);
console.log('wrote README.md for npm');
