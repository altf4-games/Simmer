import { cpSync, rmSync } from 'node:fs';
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
    if (r.continue) continue;
    if (d.kind === 'sleep' && d.until && !opts.noWait) {
      const ms = Math.max(30_000, Date.parse(d.until) - Date.now());
      warn(
        `every usable model is waiting for a reset; sleeping ${Math.round(ms / 60_000)} min (Ctrl-C is safe: state is committed)`,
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
