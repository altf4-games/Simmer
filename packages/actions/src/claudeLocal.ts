import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  BRAND,
  claudeArgs,
  editsFromSnapshots,
  isSecretFile,
  parseClaudeJson,
  parseClaudeLimit,
  versionAtLeast,
} from '@simmer/core';

/**
 * Mode B: run the user's own, unmodified `claude` binary on a scratch copy of the work tree.
 *
 * Simmer never reads, copies or passes Claude's credentials: the child gets PATH and HOME only,
 * and `claude` finds its own login the way it does when the user types the command. File and
 * search tools only (no shell, no web, no MCP); see claudeArgs in core. The result is converted
 * back into edit blocks so it passes the same path allowlist and content scan as any patch, and
 * tests still run separately in the sandbox.
 */

export interface ClaudeRunInput {
  workDir: string;
  prompt: string;
  model: string;
  minVersion: string;
  timezone: string;
  now: number;
  timeoutMs?: number;
  /** Binary to run (tests substitute a fake). */
  bin?: string;
}

export interface ClaudeRunOutput {
  ok: boolean;
  text: string | null;
  error: string | null;
  limit: { scope: string; reset_at: string | null; text: string } | null;
  changed: string[];
  unrepresentable: string[];
}

const SKIP = new Set(['.git', 'node_modules']);

export function snapshot(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size <= 512 * 1024) {
        const buf = readFileSync(p);
        if (buf.includes(0)) continue; // binary: never part of a text patch
        files.set(relative(root, p).split('\\').join('/'), buf.toString('utf8'));
      }
    }
  };
  walk(root);
  return files;
}

export function claudeVersion(bin = 'claude'): string | null {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20_000 });
  return /(\d+\.\d+\.\d+)/.exec(r.stdout ?? '')?.[1] ?? null;
}

export function runClaudeLocal(input: ClaudeRunInput): ClaudeRunOutput {
  const bin = input.bin ?? 'claude';
  const fail = (error: string): ClaudeRunOutput => ({
    ok: false,
    text: null,
    error,
    limit: null,
    changed: [],
    unrepresentable: [],
  });
  const version = claudeVersion(bin);
  if (!version)
    return fail(`could not run \`${bin} --version\`: is Claude Code installed and on PATH?`);
  if (!versionAtLeast(version, input.minVersion)) {
    return fail(
      `claude ${version} is older than ${input.minVersion} (the minimum with the 2026 environment-leak fix); update it first`,
    );
  }

  const scratch = mkdtempSync(join(tmpdir(), `${BRAND.bin}-claude-`));
  try {
    cpSync(input.workDir, scratch, {
      recursive: true,
      filter: (src) =>
        !src.split(/[\\/]/).some((part) => SKIP.has(part)) &&
        !isSecretFile(relative(input.workDir, src).split('\\').join('/')),
    });
    const before = snapshot(scratch);
    const r = spawnSync(bin, claudeArgs({ prompt: input.prompt, model: input.model }), {
      cwd: scratch,
      encoding: 'utf8',
      timeout: input.timeoutMs ?? 20 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
      // Only what `claude` needs to find itself and its own login. No provider keys, no tokens.
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        LANG: process.env.LANG ?? 'C.UTF-8',
      },
    });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const parsed = parseClaudeJson(r.stdout ?? '');
    const limit = parseClaudeLimit(parsed.result ?? out, input.now, input.timezone);
    if (limit) {
      return {
        ...fail(`Claude ${limit.scope} limit`),
        limit: {
          scope: limit.scope,
          reset_at: limit.resetAt ? new Date(limit.resetAt).toISOString() : null,
          text: limit.text,
        },
      };
    }
    if (r.error?.message.includes('ETIMEDOUT'))
      return fail('claude timed out; the attempt was abandoned');
    if (r.status !== 0 || parsed.isError)
      return fail(
        `claude exited ${r.status ?? 'abnormally'}: ${(parsed.result ?? r.stderr ?? '').slice(0, 300)}`,
      );
    const edits = editsFromSnapshots(before, snapshot(scratch));
    return {
      ok: true,
      text: edits.text,
      error: null,
      limit: null,
      changed: [...edits.created, ...edits.changed, ...edits.deleted],
      unrepresentable: edits.unrepresentable,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
