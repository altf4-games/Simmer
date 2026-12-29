import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { redactKeys, SHIPPED_REGISTRY, type Story } from '@simmer/core';
import { artifactPath, Decision, PrepareOut, type TestOut } from '../artifacts.ts';
import { loadWorkspace, readJson, readText, writeJson } from '../files.ts';
import { HARNESS_DIR, runSandboxed } from '../sandbox.ts';

/**
 * Test stage: no secrets, no network. Runs the story's acceptance tests plus every previously
 * passed story's acceptance tests (regression) inside the sandbox.
 */
/**
 * Dependencies are installed on the runner (Ubuntu, glibc), so the test container must be glibc too:
 * on Alpine (musl) native packages such as rollup, which vitest needs, fail to load (seen live on
 * the first Actions run in a fresh repo).
 */
export const TEST_IMAGE = 'node:22-bookworm-slim';

export interface TestInput {
  configDir: string;
  stateDir: string;
  workDir: string;
  outDir: string;
  image?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  registryText?: string;
}

const RESULTS = '.simmer-test-results.json';
const PROJECT_CONFIGS = [
  'vitest.config.ts',
  'vitest.config.mts',
  'vitest.config.js',
  'vitest.config.mjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.js',
  'vite.config.mjs',
];

/** Runs in every test worker, before the project's code: do failing checks still fail afterwards? */
const HARNESS_SETUP = `// Written by the test harness for this run only.
import { afterAll, expect } from 'vitest';

const wrong = [
  ['toBe', () => expect(1).toBe(2)],
  ['toEqual', () => expect({ a: 1 }).toEqual({ a: 2 })],
  ['toStrictEqual', () => expect([1]).toStrictEqual([2])],
  ['toBeTruthy', () => expect(0).toBeTruthy()],
  ['toContain', () => expect(['a']).toContain('b')],
  ['toMatch', () => expect('a').toMatch(/b/)],
  ['toMatchObject', () => expect({ a: 1 }).toMatchObject({ a: 2 })],
  ['toHaveLength', () => expect([1]).toHaveLength(2)],
  ['toBeDefined', () => expect(undefined).toBeDefined()],
  ['toBeNull', () => expect(1).toBeNull()],
  ['toBeGreaterThan', () => expect(1).toBeGreaterThan(2)],
  ['toThrow', () => expect(() => 1).toThrow()],
  ['not', () => expect(1).not.toBe(1)],
];
afterAll(() => {
  for (const [name, check] of wrong) {
    let failed = false;
    try {
      check();
    } catch {
      failed = true;
    }
    if (!failed) throw new Error('the code under test changed how expect(...).' + name + ' works');
  }
});
`;

/**
 * Write the config every test run uses. It keeps the project's plugins, aliases, environment and
 * setup files, and overrides everything that decides which tests run or count: a project's config
 * once hid the acceptance tests by accident, and a hostile one could do it on purpose. Lives in
 * its own folder, which the sandbox mounts read-only.
 */
export function harnessConfig(workDir: string): string {
  const base = PROJECT_CONFIGS.find((f) => existsSync(join(workDir, f)));
  const dir = join(workDir, HARNESS_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  writeFileSync(join(dir, 'setup.mts'), HARNESS_SETUP);
  writeFileSync(
    join(dir, 'vitest.config.mts'),
    `// Written by the test harness for this run only.
${base ? `import project from '../${base}';` : 'const project = {};'}

const env = { command: 'serve', mode: 'test', isSsrBuild: false, isPreview: false };
const config = { ...((typeof project === 'function' ? await project(env) : await project) ?? {}) };
const test = { ...(config.test ?? {}) };
for (const k of ['testNamePattern', 'runner', 'projects', 'workspace', 'reporters', 'outputFile', 'shard', 'changed', 'related', 'typecheck', 'benchmark', 'browser', 'watch', 'root', 'dir'])
  delete test[k];
export default {
  ...config,
  // An inline value stops Vite from running a postcss config next to the results.
  css: { ...(config.css ?? {}), postcss: {} },
  test: {
    ...test,
    include: ['tests/acceptance/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    exclude: ['**/node_modules/**'],
    passWithNoTests: false,
    allowOnly: true,
    retry: 0,
    bail: 0,
    isolate: true,
    dangerouslyIgnoreUnhandledErrors: false,
    setupFiles: ['./${HARNESS_DIR}/setup.mts', ...[test.setupFiles ?? []].flat()],
  },
};
`,
  );
  return `${HARNESS_DIR}/vitest.config.mts`;
}

const MAX_RESULTS_BYTES = 16 * 1024 * 1024;

/**
 * Read the results file as what it is: something untrusted code could have replaced. A link would
 * make the host read any file of the user's, and a pipe would block it for ever.
 */
export function readResults(path: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_RESULTS_BYTES) return null;
    return readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Did every expected test file run all of its tests? "Nothing failed" is not enough: a run that
 * skipped everything has no failures either.
 */
export function unrunTests(
  json: { files: { name: string; statuses: string[] }[] },
  expected: { path: string; source: string }[],
): string[] {
  return expected.flatMap(({ path, source }) => {
    const f = json.files.find((x) => x.name === path);
    if (!f || !f.statuses.includes('passed')) return [`${path} > (none of its tests ran)`];
    const maySkip = /\.(?:skip|todo|only|skipIf|runIf)\b/.test(source);
    return !maySkip && f.statuses.some((s) => s !== 'passed' && s !== 'failed')
      ? [`${path} > (some of its tests were skipped)`]
      : [];
  });
}

export function testFilesFor(stories: Story[], storyId: string): string[] {
  const s = stories.find((x) => x.id === storyId);
  const prior = stories.filter((x) => x.status === 'passed').flatMap((x) => x.acceptance);
  return [...new Set([...(s?.acceptance ?? []), ...prior])];
}

/** The test file a failed-test name ("tests/acceptance/a.test.ts > adds") belongs to. */
export const fileOf = (failedName: string): string => failedName.split(' > ')[0]!.trim();

/**
 * After a failing run and one rerun of the failed files: which failures were flaky, and does the
 * story pass? Flaky regression tests (from stories that already passed) do not block the story;
 * the story's own tests must pass on the first run, because a pass that needed a retry proves little.
 */
export function flakeVerdict(
  firstFailed: string[],
  rerunFailed: string[] | null,
  ownFiles: string[],
): { passed: boolean; flaky: string[] } {
  if (rerunFailed === null) return { passed: false, flaky: [] };
  const still = new Set(rerunFailed);
  const flaky = firstFailed.filter((t) => !still.has(t));
  if (rerunFailed.length) return { passed: false, flaky };
  const own = new Set(ownFiles);
  return { passed: !firstFailed.some((t) => own.has(fileOf(t))), flaky };
}

interface VitestJson {
  success?: boolean;
  testResults?: {
    name?: string;
    status?: string;
    message?: string;
    assertionResults?: {
      fullName?: string;
      title?: string;
      status?: string;
      failureMessages?: string[];
    }[];
  }[];
}

export function parseVitestJson(text: string): {
  passed: boolean;
  failed: string[];
  messages: string[];
  files: { name: string; statuses: string[] }[];
} | null {
  try {
    const j = JSON.parse(text) as VitestJson;
    const failed: string[] = [];
    const messages: string[] = [];
    const files: { name: string; statuses: string[] }[] = [];
    for (const f of j.testResults ?? []) {
      // A file that fails to load (a syntax error, a missing module) has no assertions, only a
      // message. Without this the model was told "no output" and could not fix it (seen live: JSX
      // in a .test.ts file, three attempts).
      const name = (f.name ?? '').replace(/^.*?(tests\/)/, '$1');
      files.push({ name, statuses: (f.assertionResults ?? []).map((a) => a.status ?? '?') });
      if (f.status === 'failed' && !(f.assertionResults ?? []).some((a) => a.status === 'failed')) {
        failed.push(`${name} > (the file failed to load)`);
        messages.push((f.message ?? 'no message').split('\n').slice(0, 12).join('\n'));
      }
      for (const a of f.assertionResults ?? []) {
        if (a.status === 'failed') {
          failed.push(
            `${(f.name ?? '').replace(/^.*?(tests\/)/, '$1')} > ${a.fullName ?? a.title ?? '?'}`,
          );
          messages.push(
            ...(a.failureMessages ?? []).map((m) => m.split('\n').slice(0, 8).join('\n')),
          );
        }
      }
    }
    return { passed: j.success === true && failed.length === 0, failed, messages, files };
  } catch {
    return null;
  }
}

export function runTest(input: TestInput): TestOut {
  const decision = readJson(artifactPath(input.outDir, 'decision'), Decision, () => {
    throw new Error('decision.json missing');
  });
  const prep = readJson(artifactPath(input.outDir, 'prepare'), PrepareOut, () => {
    throw new Error('prepare.json missing');
  });
  const done = (o: TestOut): TestOut => {
    writeJson(artifactPath(input.outDir, 'test'), o);
    return o;
  };
  if (prep.verdict !== 'ok' || !decision.story) {
    return done({
      ran: false,
      passed: false,
      sandboxed: false,
      exit_code: -1,
      failed_tests: [],
      output_excerpt: '',
      files: [],
      duration_ms: 0,
      flaky: [],
    });
  }
  const ws = loadWorkspace(input.configDir, input.stateDir, input.registryText ?? SHIPPED_REGISTRY);
  const files = testFilesFor(ws.stories?.stories ?? [], decision.story);
  const own = ws.stories?.stories.find((x) => x.id === decision.story)?.acceptance ?? [];
  const resultsPath = join(input.workDir, RESULTS);
  const started = Date.now();
  const harness = harnessConfig(input.workDir);
  const limitMs = Math.min(
    input.timeoutMs ?? 10 * 60_000,
    ws.config.caps.max_tick_minutes * 60_000,
  );
  const sources = new Map(files.map((f) => [f, readText(join(input.workDir, f)) ?? '']));
  const run = (which: string[]) => {
    rmSync(resultsPath, { recursive: true, force: true });
    const r = runSandboxed(
      {
        workspace: input.workDir,
        image: input.image ?? TEST_IMAGE,
        command: [
          'node',
          'node_modules/vitest/vitest.mjs',
          'run',
          '--reporter=json',
          `--outputFile=${RESULTS}`,
          `--config=${harness}`,
          ...which,
        ],
      },
      limitMs,
      input.env,
    );
    const text = readResults(resultsPath);
    const json = text === null ? null : parseVitestJson(text);
    if (json) {
      const missing = unrunTests(
        json,
        which.map((path) => ({ path, source: sources.get(path) ?? '' })),
      ).filter((m) => !json.failed.some((f) => fileOf(f) === fileOf(m)));
      if (missing.length) {
        json.passed = false;
        json.failed.push(...missing);
        json.messages.push(
          'Every acceptance test has to run and pass. Do not skip or filter them.',
        );
      }
    }
    return { r, json };
  };
  const { r, json } = run(files);
  let passed = r.exitCode === 0 && (json?.passed ?? false);
  let flaky: string[] = [];
  // One rerun of just the failed files tells flaky tests from real failures.
  if (!passed && r.exitCode !== 125 && json && json.failed.length) {
    const again = run([...new Set(json.failed.map(fileOf))]);
    const v = flakeVerdict(json.failed, again.json ? again.json.failed : null, own);
    passed = v.passed;
    flaky = v.flaky;
  }
  const duration = Date.now() - started;
  const slow = r.timedOut
    ? `Error: the tests did not finish within ${Math.round(limitMs / 1000)} seconds (an endless loop, or a server or timer that is never closed)\n\n`
    : '';
  const raw =
    `${slow}${flaky.length ? `These failed, then passed on a rerun (flaky: timing, order or randomness):\n- ${flaky.join('\n- ')}\n\n` : ''}${json?.messages.join('\n\n') ?? ''}\n${r.stderr}\n${r.stdout}`.trim();
  // Only the start is kept, so only the start is scanned: a test can print megabytes.
  const excerpt = redactKeys(raw.slice(0, 64_000)).slice(0, 6000);
  return done({
    ran: r.exitCode !== 125,
    passed,
    sandboxed: r.sandboxed,
    exit_code: r.exitCode,
    failed_tests: passed
      ? []
      : json?.failed.length
        ? json.failed
        : [`(the test run itself failed: ${crashLine(raw)})`],
    output_excerpt: excerpt,
    files,
    duration_ms: duration,
    flaky,
  });
}

/** First error line of a run that crashed outside any test (config error, missing module...). */
export function crashLine(output: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const m = /^\s*((?:\w*Error|Error)\b[^\n]{0,200})/m.exec(plain);
  return (m?.[1] ?? 'no output').trim();
}
