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
    });
  }
  const ws = loadWorkspace(input.configDir, input.stateDir, input.registryText ?? SHIPPED_REGISTRY);
  const files = testFilesFor(ws.stories?.stories ?? [], decision.story);
  const resultsPath = join(input.workDir, RESULTS);
  if (existsSync(resultsPath)) rmSync(resultsPath);
  const started = Date.now();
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
        ...files,
      ],
    },
    input.timeoutMs ?? 10 * 60_000,
    input.env,
  );
  const duration = Date.now() - started;
  const json = existsSync(resultsPath) ? parseVitestJson(readFileSync(resultsPath, 'utf8')) : null;
  const raw = `${json?.messages.join('\n\n') ?? ''}\n${r.stderr}\n${r.stdout}`.trim();
  const excerpt = redactKeys(raw).slice(0, 6000);
  return done({
    ran: r.exitCode !== 125,
    passed: r.exitCode === 0 && (json?.passed ?? false),
    sandboxed: r.sandboxed,
    exit_code: r.exitCode,
    failed_tests:
      json?.failed ?? (r.exitCode === 0 ? [] : ['(test run failed before reporting results)']),
    output_excerpt: excerpt,
    files,
    duration_ms: duration,
  });
}
