import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '@simmer/core';
import { runGenerate, runPlan, runPrepare, runPublish, runTest } from '@simmer/actions';
import { loadDotEnv } from '../env.ts';
import { ensureWorktrees, repoRoot } from '../repo.ts';
import { c, info, ok, warn } from '../ui.ts';

export interface LocalRunOptions {
  cwd?: string;
  /** Stop after this many ticks (default: run until done, stopped or blocked). */
  maxTicks?: number;
  /** Exit instead of sleeping when every provider is exhausted. */
  noWait?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `simmer run --local`: the same five stages as the Actions tick, run in sequence on this machine.
 * Keys come from the shell or `.env`; tests still run in the Docker sandbox and the generate
 * stage still sees only one key. On a laptop, waiting for a reset in-process is fine.
 */
export async function runLocal(opts: LocalRunOptions): Promise<void> {
  const root = repoRoot(opts.cwd);
  loadDotEnv(root);
  const p = ensureWorktrees(root, { create: false });
  let ticks = 0;
  for (;;) {
    if (opts.maxTicks !== undefined && ticks >= opts.maxTicks) {
      info(`stopping after ${ticks} tick(s) (--max-ticks)`);
      return;
    }
    ticks++;
    const now = Date.now();
    const runId = `local-${now}`;
    rmSync(p.out, { recursive: true, force: true });
    keepRecentRuns(join(p.root, `.${BRAND.bin}`, 'runs'), 20);
    const d = runPlan({
      configDir: root,
      stateDir: p.state,
      outDir: p.out,
      env: process.env,
      now,
      runId,
    });
    const label = `${c.dim(new Date(now).toLocaleTimeString())} tick ${ticks}`;
    if (d.kind === 'attempt') {
      info(`${label}: ${d.story} on ${d.model} (${d.rung})`);
      const key = d.key_env ? (process.env[d.key_env] ?? '') : '';
      await runGenerate({
        configDir: root,
        stateDir: p.state,
        workDir: p.work,
        outDir: p.out,
        key,
        now,
        env: { CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID },
      });
      const scratch = join(p.out, 'workspace');
      cpSync(p.work, scratch, { recursive: true, filter: (src) => !src.endsWith('/node_modules') });
      const prep = await runPrepare({ workDir: scratch, outDir: p.out, now });
      if (prep.verdict === 'ok')
        runTest({
          configDir: root,
          stateDir: p.state,
          workDir: scratch,
          outDir: p.out,
          env: process.env,
        });
    }
    const r = await runPublish({
      configDir: root,
      stateDir: p.state,
      workDir: p.work,
      outDir: p.out,
      now: Date.now(),
      pushRemote: false,
      onContinue: () => undefined,
    });
    info(`${label}: ${r.summary}`);
    // Keep this tick's artifacts (decision, answer, test output) for `simmer story` and debugging.
    cpSync(p.out, join(p.root, `.${BRAND.bin}`, 'runs', runId), {
      recursive: true,
      filter: (src) => !src.includes(`${join(p.out, 'workspace')}`),
    });
    if (r.continue) continue;
    const waitMs = d.until ? Date.parse(d.until) - Date.now() : Infinity;
    // A per-minute window refills in seconds: wait it out even with --no-wait.
    if (d.kind === 'sleep' && d.until && (!opts.noWait || waitMs <= 5 * 60_000)) {
      const ms = Math.max(5_000, waitMs + 1_000);
      warn(
        `every usable model is waiting for a reset; sleeping ${ms < 120_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)} min`} (Ctrl-C is safe: state is committed)`,
      );
      await sleep(ms);
      continue;
    }
    if (d.kind === 'done')
      ok(`all stories are done. Review ${BRAND.workBranch} and REPORT.md in .${BRAND.bin}/state.`);
    else warn(`stopped: ${d.reason ?? d.kind}`);
    return;
  }
}

function keepRecentRuns(dir: string, keep: number): void {
  if (!existsSync(dir)) return;
  const runs = readdirSync(dir).sort();
  for (const old of runs.slice(0, Math.max(0, runs.length - keep + 1)))
    rmSync(join(dir, old), { recursive: true, force: true });
}
