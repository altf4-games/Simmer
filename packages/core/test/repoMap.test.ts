import { describe, expect, it } from 'vitest';
import { importHints, repoMap } from '../src/loop/repoMap.ts';

describe('repo map', () => {
  it('lists source files with exports and local imports, skipping tests', () => {
    const m = repoMap([
      {
        path: 'src/count.ts',
        content:
          'export interface Counts { lines: number }\nexport function count(text: string): Counts {\n  return { lines: 0 };\n}\n',
      },
      {
        path: 'src/cli.js',
        content:
          "import { count } from './count.js';\nexport async function run(args) {}\nexport default run;\n",
      },
      { path: 'tests/acceptance/a.test.ts', content: 'export const x = 1;' },
      { path: 'README.md', content: '# x' },
    ]);
    expect(m).toBe(
      'src/cli.js  exports run(args); default  imports ./count.js\nsrc/count.ts  exports Counts; count(text: string): Counts',
    );
  });

  it('calls out one module written in two languages', () => {
    const m = repoMap([
      { path: 'src/cli.js', content: 'export function run() {}' },
      { path: 'src/cli.ts', content: 'export function run(): void {}' },
    ]);
    expect(m.split('\n')[0]).toMatch(/^NOTE: src\/cli\.js and src\/cli\.ts are the same module/);
  });

  it('is capped', () => {
    const files = Array.from({ length: 200 }, (_, i) => ({
      path: `src/m${i}.ts`,
      content: `export const value${i} = ${i};`,
    }));
    const m = repoMap(files, 500);
    expect(m.length).toBeLessThanOrEqual(502);
    expect(m.endsWith('…')).toBe(true);
  });
});

describe('import hints', () => {
  const files = ['src/count.ts', 'src/cli.js', 'package.json'];
  it('explains the .js-imports-.ts failure seen in a live run', () => {
    const err =
      'Error: Failed to load url ./count.js (resolved id: ./count.js) in /tmp/x/workspace/src/cli.js. Does the file exist?';
    const h = importHints(err, files);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatch(/Files with that name: src\/count\.ts/);
    expect(h[0]).toMatch(/from src\/cli\.js/);
  });

  it('handles node and vite wordings, and missing files', () => {
    expect(importHints("Cannot find module './util' imported from /w/src/a.ts", files)[0]).toMatch(
      /no file with that name/,
    );
    expect(importHints('Failed to resolve import "./count" from "src/cli.ts"', files)[0]).toMatch(
      /src\/count\.ts/,
    );
    expect(importHints("Cannot find module 'left-pad'", files)).toEqual([]);
  });
});
