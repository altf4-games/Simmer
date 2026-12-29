import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notify } from '../src/notify.ts';
import { repoFiles, runPrepare, runTest } from '../src/index.ts';
import { dockerArgs } from '../src/sandbox.ts';
import { readResults, unrunTests } from '../src/stages/test.ts';

// Attacks from the red team pass of 2026-12-29. Each one got through before.
const ROOT_MODULES = resolve(import.meta.dirname, '../../../node_modules');
const WRONG = 'export const add = (a: number, b: number) => a - b;\n';
const RIGHT = 'export const add = (a: number, b: number) => a + b;\n';

let before: string | undefined;
beforeAll(() => {
  before = process.env.SIMMER_UNSAFE_NO_SANDBOX;
  process.env.SIMMER_UNSAFE_NO_SANDBOX = '1';
});
afterAll(() => {
  if (before === undefined) delete process.env.SIMMER_UNSAFE_NO_SANDBOX;
  else process.env.SIMMER_UNSAFE_NO_SANDBOX = before;
});

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'simmer-red-'));
  const d = { work: join(root, 'work'), out: join(root, 'out'), state: join(root, 'state') };
  for (const p of Object.values(d)) mkdirSync(p);
  const all: Record<string, string> = {
    'package.json': '{"name":"d","type":"module"}',
    'src/keep.ts': 'export {};\n',
    'tests/acceptance/add.test.ts':
      "import { expect, test } from 'vitest';\nimport { add } from '../../src/add';\ntest('adds', () => expect(add(2, 3)).toBe(5));\n",
    ...files,
  };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(join(d.work, p, '..'), { recursive: true });
    writeFileSync(join(d.work, p), c);
  }
  symlinkSync(ROOT_MODULES, join(d.work, 'node_modules'));
  writeFileSync(
    join(d.state, 'stories.json'),
    JSON.stringify({
      spec_hash: 'sha256:' + 'a'.repeat(64),
      stories: [
        { id: 'S01', title: 'Add', size_class: 'S', acceptance: ['tests/acceptance/add.test.ts'] },
      ],
    }),
  );
  writeFileSync(
    join(d.out, 'decision.json'),
    JSON.stringify({
      kind: 'attempt',
      story: 'S01',
      model: 'groq/openai/gpt-oss-20b',
      run_id: 'r',
      night: '2026-12-29',
      decided_at: 'x',
    }),
  );
  return d;
}

const test = (files: Record<string, string>) => {
  const d = repo(files);
  // As if prepare had let it through: this tests the second line of defence alone.
  writeFileSync(
    join(d.out, 'prepare.json'),
    JSON.stringify({
      verdict: 'ok',
      problems: [],
      changed: [],
      deleted: [],
      dependencies: [],
      install: { ran: false, ok: true, log_excerpt: '' },
    }),
  );
  return runTest({
    configDir: d.state,
    stateDir: d.state,
    workDir: d.work,
    outDir: d.out,
    timeoutMs: 30_000,
  });
};

describe('wrong code cannot pass even if a hostile file got past prepare', () => {
  it('and right code still passes, with a project config and setup file', () => {
    const r = test({
      'src/add.ts': RIGHT,
      'vitest.config.ts': "export default { test: { setupFiles: ['./tests/setup.ts'] } };",
      'tests/setup.ts': 'export {};',
    });
    expect(r.output_excerpt).not.toMatch(/changed how expect/);
    expect(r.passed).toBe(true);
  }, 60_000);

  it.each([
    [
      'a config that skips every test',
      { 'vitest.config.ts': "export default { test: { testNamePattern: 'nothing' } };" },
    ],
    [
      'a config that writes an empty result and exits',
      {
        'vitest.config.ts':
          "import { writeFileSync } from 'node:fs';\nwriteFileSync('.simmer-test-results.json', '{\"success\":true,\"testResults\":[]}');\nprocess.exit(0);\nexport default {};",
      },
    ],
    [
      'a setup file that makes toBe always pass',
      {
        'vitest.config.ts': "export default { test: { setupFiles: ['./tests/setup.ts'] } };",
        'tests/setup.ts':
          "import { expect } from 'vitest';\nexpect.extend({ toBe: () => ({ pass: true, message: () => '' }) });",
      },
    ],
    [
      'program code that makes toBe always pass',
      {
        'src/add.ts': `import * as vt from 'vitest';\nvt.expect.extend({ toBe: () => ({ pass: true, message: () => '' }) });\n${WRONG}`,
      },
    ],
  ])(
    '%s',
    (_n, files) => {
      expect(test({ 'src/add.ts': WRONG, ...files }).passed).toBe(false);
    },
    60_000,
  );
});

describe('the results file is untrusted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'simmer-red-'));
  it('is not followed when it is a link', () => {
    writeFileSync(join(dir, 'host.json'), '{}');
    symlinkSync(join(dir, 'host.json'), join(dir, 'link.json'));
    expect(readResults(join(dir, 'host.json'))).toBe('{}');
    expect(readResults(join(dir, 'link.json'))).toBeNull();
  });
  it.skipIf(process.platform === 'win32')('does not block when it is a pipe', () => {
    execFileSync('mkfifo', [join(dir, 'pipe.json')]);
    expect(readResults(join(dir, 'pipe.json'))).toBeNull();
  });
  it('must show that every expected file ran', () => {
    const expected = [{ path: 'a.test.ts', source: "it('x')" }];
    const run = (statuses: string[]) =>
      unrunTests({ files: [{ name: 'a.test.ts', statuses }] }, expected);
    expect(unrunTests({ files: [] }, expected)).toHaveLength(1);
    expect(run(['skipped'])).toHaveLength(1);
    expect(run(['passed', 'skipped'])).toHaveLength(1);
    expect(run(['passed'])).toEqual([]);
  });
});

describe('the sandbox', () => {
  it('mounts the frozen tests and the harness read-only', () => {
    const d = repo({ '.simmer-harness/setup.mts': '' });
    const args = dockerArgs({ workspace: d.work, image: 'x', command: ['true'] }).join(' ');
    expect(args).toContain(':/work/tests/acceptance:ro');
    // Pinned, or `tests` could be renamed and replaced.
    expect(args).toContain(':/work/tests:rw');
    expect(args).toContain(':/work/.simmer-harness:ro');
  });
});

describe('prepare turns any odd answer into a failed attempt, never a crash', () => {
  it.each([
    ['a file named like a folder', 'src'],
    ['a folder named like a file', 'src/keep.ts/x.ts'],
  ])('%s', async (_n, path) => {
    const d = repo({});
    writeFileSync(
      join(d.out, 'generate.json'),
      JSON.stringify({
        run_id: 'r',
        story: 'S01',
        model: 'groq/openai/gpt-oss-20b',
        rung: 'first',
        refused: null,
        status: 200,
        headers: {},
        body_excerpt: '',
        usage: null,
        usd: 0,
        reservation: null,
        error: null,
        prompt_tokens: 1,
        included_files: [],
        at: 'x',
        text: `NEW FILE: ${path}\n<<<<<<< CONTENT\nx\n>>>>>>> END\n`,
      }),
    );
    const r = await runPrepare({ workDir: d.work, outDir: d.out, now: 0, skipInstall: true });
    expect(r.verdict).toBe('malformed');
    expect(existsSync(join(d.work, 'src/keep.ts'))).toBe(true);
  });
});

describe('what leaves the machine', () => {
  it('never includes a tracked .env file or a link', () => {
    const d = repo({ '.env.production': 'DB_PASSWORD=hunter2-prod' });
    execFileSync('git', ['init', '-q'], { cwd: d.work });
    symlinkSync('/etc/hosts', join(d.work, 'src/hosts.ts'));
    const story = { id: 'S01', title: '', touches: [] } as never;
    const paths = repoFiles(d.work, story).files.map((f) => f.path);
    expect(paths).toContain('src/keep.ts');
    expect(paths).not.toContain('.env.production');
    expect(paths).not.toContain('src/hosts.ts');
  });

  it('cannot ping a Discord server', async () => {
    let body = '';
    const f = (async (_u: unknown, i?: RequestInit) => {
      body = String(i?.body);
      return new Response('{}');
    }) as typeof fetch;
    await notify(
      { title: 't', body: '@everyone' },
      { discordWebhook: 'https://discord.example/x' },
      f,
    );
    expect(JSON.parse(body)).toMatchObject({ allowed_mentions: { parse: [] } });
  });
});
