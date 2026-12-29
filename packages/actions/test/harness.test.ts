import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { harnessConfig } from '../src/stages/test.ts';

const ROOT_MODULES = resolve(import.meta.dirname, '../../../node_modules');

function project(config: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'simmer-harness-'));
  mkdirSync(join(dir, 'tests/acceptance'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  symlinkSync(ROOT_MODULES, join(dir, 'node_modules'));
  writeFileSync(
    join(dir, 'tests/acceptance/a.test.ts'),
    "import { it, expect } from 'vitest';\nit('runs', () => expect(1).toBe(1));\n",
  );
  if (config) writeFileSync(join(dir, 'vitest.config.ts'), config);
  return dir;
}

const vitest = (dir: string, extra: string[]) =>
  spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', ...extra, 'tests/acceptance/a.test.ts'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' } },
  );

describe('the test harness config', () => {
  it('is written even when the project has no config, so there is always a check on expect', () => {
    expect(harnessConfig(project(null))).toBe('.simmer-harness/vitest.config.mts');
  });

  it('still finds the acceptance tests when the project narrows include', () => {
    const dir = project(
      "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'] } });\n",
    );
    // Without the harness the project's config hides the test: the failure seen live.
    expect(vitest(dir, []).status).not.toBe(0);
    const h = harnessConfig(dir);
    const r = vitest(dir, [`--config=${h}`]);
    expect(r.stdout + r.stderr).toMatch(/1 passed/);
    expect(r.status).toBe(0);
  }, 60_000);
});

import { parseVitestJson } from '../src/stages/test.ts';

describe('a test file that fails to load', () => {
  it('is reported with vitest message, not as "no output"', () => {
    const json = JSON.stringify({
      success: false,
      testResults: [
        {
          name: '/w/tests/acceptance/s07.ui-render.test.ts',
          status: 'failed',
          message: 'Transform failed with 1 error:\n[PARSE_ERROR] Expected `>` but found `/`',
          assertionResults: [],
        },
      ],
    });
    const r = parseVitestJson(json)!;
    expect(r.passed).toBe(false);
    expect(r.failed).toEqual([
      'tests/acceptance/s07.ui-render.test.ts > (the file failed to load)',
    ]);
    expect(r.messages[0]).toMatch(/PARSE_ERROR/);
  });
});
