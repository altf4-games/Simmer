import { describe, expect, it } from 'vitest';
import { crashLine, fileOf, flakeVerdict } from '../src/stages/test.ts';

const own = ['tests/acceptance/streaks.test.ts'];
const reg = 'tests/acceptance/habits.test.ts > lists habits';
const mine = 'tests/acceptance/streaks.test.ts > counts across midnight';

describe('flaky tests', () => {
  it('names the file of a failed test', () => {
    expect(fileOf(mine)).toBe('tests/acceptance/streaks.test.ts');
  });

  it('a regression test that passes on rerun is flaky and does not block the story', () => {
    expect(flakeVerdict([reg], [], own)).toEqual({ passed: true, flaky: [reg] });
  });

  it("the story's own test passing only on rerun is not a pass", () => {
    expect(flakeVerdict([mine], [], own)).toEqual({ passed: false, flaky: [mine] });
  });

  it('a test that fails twice is a real failure', () => {
    expect(flakeVerdict([reg, mine], [mine], own)).toEqual({ passed: false, flaky: [reg] });
  });

  it('a rerun that produced no report is a failure', () => {
    expect(flakeVerdict([reg], null, own)).toEqual({ passed: false, flaky: [] });
  });
});

describe('a crashed test run', () => {
  it('reports the first error line, without colour codes', () => {
    const out =
      "\x1b[31m⎯⎯ Unhandled Error ⎯⎯\x1b[39m\n\x1b[31m\x1b[1mError\x1b[22m: ENOENT: no such file or directory, mkdir 'node_modules/.vite'\x1b[39m\n  at x";
    expect(crashLine(out)).toBe(
      "Error: ENOENT: no such file or directory, mkdir 'node_modules/.vite'",
    );
    expect(crashLine('TypeError: x is not a function')).toBe('TypeError: x is not a function');
    expect(crashLine('')).toBe('no output');
  });
});

import { emptyLedger, Config, findModel, parseRegistry, SHIPPED_REGISTRY } from '@simmer/core';
import { callModel } from '../src/proxy.ts';

describe('a patch sent as a tool call', () => {
  it('is recovered from a Groq 400 tool_use_failed and counted as a completed call', async () => {
    const reg = parseRegistry(SHIPPED_REGISTRY);
    const ref = findModel(reg, 'groq/openai/gpt-oss-20b')!;
    const patch = '*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch';
    const body = JSON.stringify({
      error: {
        code: 'tool_use_failed',
        message: 'Tool choice is none, but model called a tool',
        failed_generation: JSON.stringify({
          name: 'repo_browser.apply_patch',
          arguments: { patch },
        }),
      },
    });
    let sent = '';
    const f = (async (_u: string, init: { body: string }) => {
      sent = init.body;
      return new Response(body, { status: 400 });
    }) as unknown as typeof fetch;
    const out = await callModel({
      ref,
      messages: [{ role: 'user', content: 'x' }],
      maxTokens: 500,
      key: 'k',
      ledger: emptyLedger(),
      config: Config.parse({}),
      night: 'n',
      story: 'S01',
      now: Date.parse('2026-12-13T20:00:00Z'),
      fetchImpl: f,
    });
    expect(out).toMatchObject({
      ok: true,
      status: 200,
      text: patch,
      recovered: 'tool call (HTTP 400)',
    });
    // The registry's request_params reach the provider.
    expect(JSON.parse(sent)).toMatchObject({
      reasoning_effort: 'low',
      model: 'openai/gpt-oss-20b',
    });
  });
});

import { regressionNote } from '../src/stages/generate.ts';

describe('regression feedback', () => {
  it('names tests from earlier stories that the last attempt broke', () => {
    const note = regressionNote(
      [
        'tests/acceptance/s01_skeleton.test.ts > S01 src/cli.ts exports a run helper',
        'tests/acceptance/s03.test.ts > prints',
      ],
      ['tests/acceptance/s03.test.ts'],
    );
    expect(note).toHaveLength(1);
    expect(note[0]).toContain('broke a test from earlier stories');
    expect(note[0]).toContain(
      '- tests/acceptance/s01_skeleton.test.ts > S01 src/cli.ts exports a run helper',
    );
    expect(note[0]).not.toContain('s03.test.ts');
    expect(
      regressionNote(['tests/acceptance/s03.test.ts > prints'], ['tests/acceptance/s03.test.ts']),
    ).toEqual([]);
  });
});
