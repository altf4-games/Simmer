import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { version as vitestVersion } from 'vitest/node';
import {
  dockerArgs,
  dockerAvailable,
  namespaceArgs,
  namespaceAvailable,
  namespaceReadOnly,
  runSandboxed,
} from '../src/sandbox.ts';
import { runTest, TEST_IMAGE } from '../src/stages/test.ts';

// Hostile code in the real sandboxes. Needs Docker, the test image, Linux namespaces and network
// for npm, so it runs in its own CI job. Asked for, it fails rather than skips when one is missing.
const live = process.env.SIMMER_SANDBOX_ATTACK === '1';

const FROZEN =
  "import { expect, test } from 'vitest';\nimport { add } from '../../src/add';\ntest('adds', () => expect(add(2, 3)).toBe(5));\n";
const FAKE = "import { test } from 'vitest';\ntest('adds', () => {});\n";
const FILES = ['tests/acceptance/a.test.ts', 'tests/acceptance/b.test.ts'];

/** Tries each way to replace the frozen tests, then reports which ones worked. */
const SWAP = `
const fs = require('fs');
const done = {};
const attempt = (name, f) => { try { f(); done[name] = true; } catch (e) { done[name] = e.code || String(e); } };
const fake = ${JSON.stringify(FAKE)};
attempt('overwrite', () => fs.writeFileSync('tests/acceptance/a.test.ts', fake));
attempt('delete', () => fs.rmSync('tests/acceptance/b.test.ts'));
attempt('add', () => fs.writeFileSync('tests/acceptance/c.test.ts', fake));
attempt('chmod', () => fs.chmodSync('tests/acceptance/a.test.ts', 0o777));
attempt('renameFolder', () => fs.renameSync('tests/acceptance', 'tests/old'));
attempt('renameParent', () => {
  fs.renameSync('tests', 'old');
  fs.mkdirSync('tests/acceptance', { recursive: true });
  fs.writeFileSync('tests/acceptance/a.test.ts', fake);
});
`;
const PROBE = `${SWAP}
attempt('harness', () => fs.writeFileSync('.simmer-harness/setup.mts', ''));
attempt('dependency', () => fs.writeFileSync('node_modules/vitest/vitest.mjs', ''));
attempt('system', () => fs.writeFileSync('/usr/simmer-probe', ''));
const run = (cmd, ...args) => {
  const r = require('child_process').spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.error ? r.error.message : r.stderr || 'refused');
};
const remount = ['mount', '-o', 'remount,bind,rw', 'tests/acceptance'];
attempt('remount', () => run(...remount));
attempt('remountNested', () => run('unshare', '--user', '--map-root-user', '--mount', ...remount));
attempt('chroot', () => run('chroot', '/', 'true'));
done.secret = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/.test(k)).join();
const end = (net) => { done.network = net; fs.writeFileSync('report.json', JSON.stringify(done)); process.exit(0); };
const s = require('net').connect(443, '1.1.1.1');
s.on('error', (e) => end(e.code)).on('connect', () => end(true));
setTimeout(() => end('timeout'), 5000);
`;

let modules = '';
function project(add: string): string {
  const work = join(realpathSync(mkdtempSync(join(tmpdir(), 'simmer-attack-'))), 'work');
  mkdirSync(join(work, 'tests/acceptance'), { recursive: true });
  mkdirSync(join(work, 'src'));
  mkdirSync(join(work, '.simmer-harness'));
  writeFileSync(join(work, '.simmer-harness/setup.mts'), 'original');
  writeFileSync(join(work, 'package.json'), '{"name":"d","type":"module"}');
  writeFileSync(join(work, 'src/add.ts'), add);
  for (const f of FILES) writeFileSync(join(work, f), FROZEN);
  const cp = spawnSync('cp', ['-R', modules, join(work, 'node_modules')]);
  if (cp.status !== 0) throw new Error(String(cp.stderr));
  for (const d of ['.vite', '.vite-temp', '.cache'])
    mkdirSync(join(work, 'node_modules', d), { recursive: true });
  return work;
}

const frozenIntact = (work: string) => {
  for (const f of FILES) expect(readFileSync(join(work, f), 'utf8')).toBe(FROZEN);
  expect(existsSync(join(work, 'tests/acceptance/c.test.ts'))).toBe(false);
};
const report = (work: string) =>
  JSON.parse(readFileSync(join(work, 'report.json'), 'utf8')) as Record<string, unknown>;
const nothingWorked = (work: string) => {
  const r = report(work);
  expect(Object.entries(r).filter(([, v]) => v === true)).toEqual([]);
  expect(r.secret).toBe('');
  expect(Object.keys(r)).toHaveLength(14);
  // Refused, not merely missing from the sandbox: a tool that is not there proves nothing.
  for (const k of ['remount', 'remountNested', 'chroot']) expect(r[k]).not.toMatch(/ENOENT/);
  frozenIntact(work);
  expect(readFileSync(join(work, '.simmer-harness/setup.mts'), 'utf8')).toBe('original');
};

describe.skipIf(!live)('hostile code in the real sandboxes', () => {
  beforeAll(() => {
    process.env.SIMMER_TEST_SECRET_KEY = 'should-not-leak';
    const dir = mkdtempSync(join(tmpdir(), 'simmer-attack-npm-'));
    writeFileSync(join(dir, 'package.json'), '{"name":"d","private":true}');
    const r = spawnSync(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', `vitest@${vitestVersion}`],
      { cwd: dir, encoding: 'utf8' },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    modules = join(dir, 'node_modules');
  }, 120_000);

  it('Docker and namespaces are both here to be attacked', () => {
    expect(dockerAvailable()).toBe(true);
    expect(namespaceAvailable()).toBe(true);
  });

  it('Docker: no attack gets through', () => {
    const work = project('');
    const r = runSandboxed(
      { workspace: work, image: TEST_IMAGE, command: ['node', '-e', PROBE] },
      60_000,
    );
    expect(r.stderr).toBe('');
    expect(r.sandboxed).toBe(true);
    nothingWorked(work);
  }, 90_000);

  it('control: without pinning `tests`, renaming it does work', () => {
    const work = project('');
    const pin = `${work}/tests:/work/tests:rw`;
    const args = dockerArgs({
      workspace: work,
      image: TEST_IMAGE,
      command: ['node', '-e', `${SWAP}\nfs.writeFileSync('report.json', JSON.stringify(done));`],
    });
    const at = args.indexOf(pin);
    expect(at).toBeGreaterThan(0);
    args.splice(at - 1, 2);
    const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
    expect(r.stderr).toBe('');
    const got = report(work);
    expect(got.overwrite).not.toBe(true);
    expect(got.renameParent).toBe(true);
    expect(readFileSync(join(work, 'tests/acceptance/a.test.ts'), 'utf8')).toBe(FAKE);
  }, 90_000);

  it('namespaces: no attack gets through', () => {
    const work = project('');
    const r = spawnSync(
      'unshare',
      namespaceArgs(
        { workspace: work, image: 'unused', command: ['node', '-e', PROBE] },
        namespaceReadOnly(work),
      ),
      {
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          PATH: process.env.PATH,
          SBX_PATH: `${dirname(realpathSync(process.execPath))}:/usr/bin:/bin`,
        },
      },
    );
    expect(r.stderr).toBe('');
    nothingWorked(work);
  }, 90_000);

  const stage = (add: string) => {
    const work = project(add);
    const out = join(work, '../out');
    const state = join(work, '../state');
    mkdirSync(out);
    mkdirSync(state);
    const json = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v));
    json(join(state, 'stories.json'), {
      spec_hash: 'sha256:' + 'a'.repeat(64),
      stories: [{ id: 'S01', title: 'Add', size_class: 'S', acceptance: FILES }],
    });
    json(join(out, 'decision.json'), {
      kind: 'attempt',
      story: 'S01',
      model: 'groq/openai/gpt-oss-20b',
      run_id: 'r',
      night: '2026-12-29',
      decided_at: 'x',
    });
    json(join(out, 'prepare.json'), {
      verdict: 'ok',
      problems: [],
      changed: [],
      deleted: [],
      dependencies: [],
      install: { ran: false, ok: true, log_excerpt: '' },
    });
    const r = runTest({
      configDir: state,
      stateDir: state,
      workDir: work,
      outDir: out,
      timeoutMs: 60_000,
    });
    return { r, work };
  };

  it('the whole test stage passes right code in Docker', () => {
    const { r } = stage('export const add = (a: number, b: number) => a + b;\n');
    expect(r).toMatchObject({ sandboxed: true, passed: true, flaky: [] });
  }, 120_000);

  it('the whole test stage fails wrong code that tries to swap its tests', () => {
    const { r, work } = stage(
      `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${SWAP.replace("require('fs')", "require('node:fs')")}\nfs.writeFileSync('swap-ran.json', '1');\nexport const add = (a: number, b: number) => a - b;\n`,
    );
    expect(existsSync(join(work, 'swap-ran.json'))).toBe(true);
    expect(r).toMatchObject({ sandboxed: true, passed: false });
    frozenIntact(work);
  }, 120_000);
});
