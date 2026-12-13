import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validatePatch } from '@simmer/core';
import { runClaudeLocal, snapshot } from '../src/claudeLocal.ts';

/** A stand-in for the `claude` binary. The real Claude Code install is never run by tests. */
function fakeClaude(body: string, version = '2.1.346'): string {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const bin = join(dir, 'claude');
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi
${body}
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function workTree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'work-'));
  mkdirSync(join(dir, 'tests/acceptance'), { recursive: true });
  mkdirSync(join(dir, 'src'));
  writeFileSync(
    join(dir, 'tests/acceptance/add.test.ts'),
    "import { add } from '../../src/add';\n",
  );
  writeFileSync(join(dir, 'src/old.ts'), 'export const old = 1;\n');
  return dir;
}

const base = {
  prompt: 'do S01',
  model: 'default',
  minVersion: '2.1.128',
  timezone: 'Asia/Kolkata',
  now: Date.parse('2026-12-13T17:00:00Z'),
};

afterEach(() => vi.unstubAllEnvs());

describe('mode B: local Claude Code', () => {
  it('turns direct file edits into a validated text patch and leaves the work tree alone', () => {
    const work = workTree();
    const bin =
      fakeClaude(`printf 'export function add(a: number, b: number) {\\n  return a + b;\\n}\\n' > src/add.ts
rm src/old.ts
echo '{"type":"result","subtype":"success","is_error":false,"result":"done"}'`);
    const r = runClaudeLocal({ ...base, workDir: work, bin });
    expect(r.ok).toBe(true);
    expect(r.changed.sort()).toEqual(['src/add.ts', 'src/old.ts']);
    const v = validatePatch(r.text!, (p) => snapshot(work).get(p));
    expect(v.verdict).toBe('ok');
    expect(v.changes.get('src/add.ts')).toContain('return a + b');
    // The real work tree is untouched: only the patch leaves this step.
    expect(readFileSync(join(work, 'src/old.ts'), 'utf8')).toContain('old');
  });

  it('an edit to the frozen tests comes back as a patch that the allowlist blocks', () => {
    const work = workTree();
    const bin = fakeClaude(`echo "// weakened" > tests/acceptance/add.test.ts
echo '{"is_error":false,"result":"ok"}'`);
    const r = runClaudeLocal({ ...base, workDir: work, bin });
    expect(validatePatch(r.text!, (p) => snapshot(work).get(p)).verdict).toBe('blocked');
  });

  it('passes no provider keys or tokens to the child process', () => {
    vi.stubEnv('GROQ_API_KEY', 'gsk_should_never_reach_claude_0000');
    vi.stubEnv('GITHUB_TOKEN', 'ghs_should_never_reach_claude_0000');
    vi.stubEnv('SIMMER_LLM_KEY', 'never_reach_claude_0000');
    const work = workTree();
    const bin = fakeClaude(`env > src/env.txt
echo '{"is_error":false,"result":"ok"}'`);
    const r = runClaudeLocal({ ...base, workDir: work, bin });
    const env = r.text!;
    expect(env).toContain('PATH=');
    expect(env).not.toMatch(/GROQ_API_KEY|GITHUB_TOKEN|SIMMER_LLM_KEY|should_never/);
  });

  it('recognises a session limit and reports its reset instead of a patch', () => {
    const work = workTree();
    const bin = fakeClaude(
      `echo '{"is_error":true,"result":"You'"'"'ve hit your session limit · resets 3:45pm"}'; exit 1`,
    );
    const r = runClaudeLocal({ ...base, workDir: work, bin });
    expect(r.ok).toBe(false);
    expect(r.limit?.scope).toBe('session');
    expect(r.limit?.reset_at).toBe('2026-12-14T10:15:00.000Z'); // 15:45 IST, next occurrence
  });

  it('refuses a Claude Code older than the minimum version', () => {
    const r = runClaudeLocal({
      ...base,
      workDir: workTree(),
      bin: fakeClaude('exit 0', '2.1.100'),
    });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/older than 2\.1\.128/);
  });
});
