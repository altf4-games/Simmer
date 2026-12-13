import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { redactKeys, SHIPPED_REGISTRY, type Story } from '@simmer/core';
import { artifactPath, Decision, PrepareOut, type TestOut } from '../artifacts.ts';
import { loadWorkspace, readJson, writeJson } from '../files.ts';
import { runSandboxed } from '../sandbox.ts';

/**
 * Test stage: no secrets, no network. Runs the story's acceptance tests plus every previously
 * passed story's acceptance tests (regression) inside the sandbox.
 */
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
    assertionResults?: {
      fullName?: string;
      title?: string;
      status?: string;
      failureMessages?: string[];
    }[];
  }[];
}

export function parseVitestJson(
  text: string,
): { passed: boolean; failed: string[]; messages: string[] } | null {
  try {
    const j = JSON.parse(text) as VitestJson;
    const failed: string[] = [];
    const messages: string[] = [];
    for (const f of j.testResults ?? []) {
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
    return { passed: j.success === true && failed.length === 0, failed, messages };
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
  if (existsSync(resultsPath)) rmSync(resultsPath);
  const started = Date.now();
  const run = (which: string[]) => {
    if (existsSync(resultsPath)) rmSync(resultsPath);
    const r = runSandboxed(
      {
        workspace: input.workDir,
        image: input.image ?? 'node:22-alpine',
        command: [
          'node',
          'node_modules/vitest/vitest.mjs',
          'run',
          '--reporter=json',
          `--outputFile=${RESULTS}`,
          ...which,
        ],
      },
      input.timeoutMs ?? 10 * 60_000,
      input.env,
    );
    const json = existsSync(resultsPath)
      ? parseVitestJson(readFileSync(resultsPath, 'utf8'))
      : null;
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
  const raw =
    `${flaky.length ? `These failed, then passed on a rerun (flaky: timing, order or randomness):\n- ${flaky.join('\n- ')}\n\n` : ''}${json?.messages.join('\n\n') ?? ''}\n${r.stderr}\n${r.stdout}`.trim();
  const excerpt = redactKeys(raw).slice(0, 6000);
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
