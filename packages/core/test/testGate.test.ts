import { describe, expect, it } from 'vitest';
import { validatePatch } from '../src/edits/index.ts';
import { isSecretFile } from '../src/guards/secretFiles.ts';
import { testConfigProblem, testGateProblems } from '../src/guards/testGate.ts';
import { scanContent } from '../src/guards/patchContent.ts';
import { redactKeys } from '../src/guards/keyScanner.ts';

const cfg = (body: string, head = '') =>
  `import { defineConfig } from 'vitest/config';\n${head}\nexport default defineConfig(${body});\n`;

describe('test configs a model may write', () => {
  it.each([
    [
      'react',
      cfg(
        "{ plugins: [react()], test: { environment: 'jsdom', globals: true, setupFiles: ['./tests/setup.ts'] } }",
        "import react from '@vitejs/plugin-react';",
      ),
    ],
    [
      'alias',
      cfg(
        "{ resolve: { alias: { '@': path.resolve(__dirname, './src') } } }",
        "import path from 'node:path';",
      ),
    ],
    [
      'alias by URL',
      cfg(
        "{ resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } } }",
        "import { fileURLToPath, URL } from 'node:url';",
      ),
    ],
    ['function', cfg("({ mode }) => ({ base: mode === 'production' ? '/x/' : '/' })")],
    ['plain object', "export default { test: { environment: 'node' } };"],
  ])('%s is accepted', (_n, src) => expect(testConfigProblem(src)).toBeNull());

  it.each([
    ['writes a results file', cfg('{}', "import { writeFileSync } from 'node:fs';")],
    ['exits', cfg('{}', 'process.exit(0);')],
    ['imports at run time', cfg('{}', "import('node:fs');")],
    ['reaches a constructor', cfg('{}', "[]['constructor']['constructor']('x')();")],
    ['has an inline plugin', cfg('{ plugins: [{ transform(code) { return code; } }] }')],
    ['filters by name', cfg("{ test: { testNamePattern: 'nothing' } }")],
    ['filters by quoted name', cfg("{ test: { 'testNamePattern': 'nothing' } }")],
    ['swaps the reporter', cfg("{ test: { reporters: ['./r.ts'] } }")],
    ['aliases vitest', cfg("{ resolve: { alias: { vitest: './src/fake.ts' } } }")],
    ['has a global setup', cfg("{ test: { globalSetup: './g.ts' } }")],
    ['has its own environment', cfg("{ test: { environment: './env.ts' } }")],
    ['imports a local file', cfg('{}', "import x from './src/x';")],
    ['hides text in escapes', cfg("{ test: { 'test\\u004eamePattern': 'x' } }")],
  ])('one that %s is refused', (_n, src) => expect(testConfigProblem(src)).not.toBeNull());
});

describe('patches that change the test run', () => {
  const problems = (path: string, src: string, tree: Record<string, string> = {}) =>
    testGateProblems(new Map([[path, src]]), (p) => tree[p]);

  it('refuses code that changes expect, imports vitest or mocks project modules', () => {
    expect(problems('tests/setup.ts', 'expect.extend({ toBe: () => 1 });')).toHaveLength(1);
    expect(problems('src/a.ts', "import * as vt from 'vitest';")).toHaveLength(1);
    expect(problems('tests/setup.ts', "vi.mock('../src/a', () => ({}));")).toHaveLength(1);
  });

  it('accepts a normal setup file and normal unit tests', () => {
    expect(
      problems(
        'tests/setup.ts',
        "import '@testing-library/jest-dom/vitest';\nimport { afterEach } from 'vitest';",
      ),
    ).toEqual([]);
    expect(
      problems('src/a.test.ts', "import { expect, it } from 'vitest';\nit('x', () => {});"),
    ).toEqual([]);
  });

  it("protects a file the user's own config loads", () => {
    const tree = { 'vite.config.ts': "import p from './build/plugin';" };
    expect(problems('build/plugin.ts', 'export default 1;', tree)).toHaveLength(1);
    expect(problems('src/a.ts', 'export default 1;', tree)).toEqual([]);
  });

  it('marks the whole answer malformed, so the model gets another try', () => {
    const v = validatePatch(
      `NEW FILE: vitest.config.ts\n<<<<<<< CONTENT\n${cfg("{ test: { testNamePattern: 'x' } }")}\n>>>>>>> END\n`,
      () => undefined,
    );
    expect(v.verdict).toBe('malformed');
  });

  it('refuses a dependency version that is not text', () => {
    const v = validatePatch(
      'NEW FILE: package.json\n<<<<<<< CONTENT\n{"dependencies":{"zod":5}}\n>>>>>>> END\n',
      () => undefined,
    );
    expect(v.verdict).toBe('malformed');
  });
});

describe('files whose contents never go to a model', () => {
  it.each([
    '.env',
    'apps/web/.env.production',
    'credentials.json',
    'secrets.yml',
    'a.pem',
    '.aws/config',
  ])('%s', (p) => expect(isSecretFile(p)).toBe(true));
  it.each([
    '.env.example',
    'src/credentials.ts',
    'src/secret.ts',
    'src/environment.ts',
    'package.json',
  ])('but %s may', (p) => expect(isSecretFile(p)).toBe(false));
});

describe('scanners stay fast on hostile text', () => {
  it('handles 400 KB in well under the seconds it once took', () => {
    const t = performance.now();
    redactKeys('-eyJabcdefghij'.repeat(28_000));
    scanContent('src/a.ts', 'nc '.repeat(32_000));
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
