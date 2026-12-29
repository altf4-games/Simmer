import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND, redactKeys, SHIPPED_REGISTRY } from '@simmer/core';
import {
  channelsFrom,
  keysPresent,
  loadWorkspace,
  runGenerate,
  runPlan,
  runPrepare,
  runPublish,
  runTest,
} from '@simmer/actions';
import { loadDotEnv } from '../env.ts';
import { ensureWorktrees, localBase, repoRoot } from '../repo.ts';
import { restoreCursorOnExit } from '../tui/live.ts';
import { theme } from '../tui/term.ts';
import { TickView } from '../tui/tickView.ts';
import { info, ok, warn } from '../ui.ts';

export interface LocalRunOptions {
  cwd?: string;
  /** Stop after this many ticks (default: run until done, stopped or blocked). */
  maxTicks?: number;
  /** Exit instead of sleeping when every provider is exhausted. */
  noWait?: boolean;
  /** Print one JSON event per line instead of drawing (for the interactive app). */
  events?: boolean;
}

/** What the loop reports as it goes: drawn by TickView, or streamed as JSON by EventView. */
export interface RunView {
  attempt(
    story: string,
    title: string,
    model: string,
    rung: string,
    tick: number,
  ): (stage: string) => void;
  result(summary: string, startedAt: number, model?: string): void;
  wait(until: number, reason: string, sleep: (ms: number) => Promise<void>): Promise<void>;
  close(): void;
}

/** One line of `run --local --events` output. */
export type RunEvent =
  | {
      ev: 'attempt';
      story: string;
      title: string;
      model: string;
      rung: string;
      tick: number;
      at: number;
    }
  | { ev: 'stage'; stage: string; at: number }
  | { ev: 'result'; summary: string; startedAt: number; model?: string; at: number }
  | { ev: 'wait'; until: number; reason: string; at: number }
  | { ev: 'waited'; from: number; until: number; reason: string; at: number };

export const EVENT_MARK = '\u0000simmer:';

/** Streams the loop as JSON lines, each prefixed with a mark that ordinary output never has. */
export class EventView implements RunView {
  private readonly emit: (e: RunEvent) => void;
  constructor(write: (line: string) => void = (l) => process.stdout.write(`${l}\n`)) {
    this.emit = (e) => write(`${EVENT_MARK}${JSON.stringify(e)}`);
  }
  attempt(story: string, title: string, model: string, rung: string, tick: number) {
    this.emit({ ev: 'attempt', story, title, model, rung, tick, at: Date.now() });
    return (stage: string) => this.emit({ ev: 'stage', stage, at: Date.now() });
  }
  result(summary: string, startedAt: number, model?: string): void {
    this.emit({ ev: 'result', summary, startedAt, ...(model ? { model } : {}), at: Date.now() });
  }
  async wait(until: number, reason: string, sleep: (ms: number) => Promise<void>): Promise<void> {
    const from = Date.now();
    this.emit({ ev: 'wait', until, reason, at: from });
    await sleep(Math.max(0, until - from));
    this.emit({ ev: 'waited', from, until, reason, at: Date.now() });
  }
  close(): void {}
}

/** Parse one output line of `run --local --events`; null for ordinary text. */
export function parseEvent(line: string): RunEvent | null {
  if (!line.startsWith(EVENT_MARK)) return null;
  try {
    return JSON.parse(line.slice(EVENT_MARK.length)) as RunEvent;
  } catch {
    return null;
  }
}

/** Sleep, but wake early when a stop is asked for (`simmer stop`, or Esc in the app). */
export async function sleepUnlessStopped(ms: number, root: string, step = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (existsSync(stopFile(root))) return;
    await new Promise<void>((r) => setTimeout(r, Math.min(step, end - Date.now())));
  }
}

/**
 * `simmer run --local`: the same five stages as the Actions tick, run in sequence on this machine.
 * Keys come from the shell or `.env`; tests still run in the Docker sandbox and the generate
 * stage still sees only one key. On a laptop, waiting for a reset in-process is fine.
 */
export async function runLocal(opts: LocalRunOptions): Promise<void> {
  const root = repoRoot(opts.cwd);
  loadDotEnv(root);
  const p = ensureWorktrees(root, { create: false });
  const tz = loadWorkspace(root, p.state, SHIPPED_REGISTRY).config.schedule.timezone;
  const view: RunView = opts.events ? new EventView() : new TickView(theme(), tz);
  if (!opts.events) restoreCursorOnExit();
  rmSync(stopFile(root), { force: true });
  try {
    await loop(opts, root, p, view, tz);
  } finally {
    view.close();
  }
}

async function loop(
  opts: LocalRunOptions,
  root: string,
  p: ReturnType<typeof ensureWorktrees>,
  view: RunView,
  tz: string,
): Promise<void> {
  let ticks = 0;
  for (;;) {
    // Asked to stop (Esc or /stop in the app, possibly closed since): end between steps.
    if (existsSync(stopFile(root))) {
      rmSync(stopFile(root), { force: true });
      view.close();
      info('stopped, as asked. Start again with /run, or `simmer run --local`.');
      return;
    }
    if (opts.maxTicks !== undefined && ticks >= opts.maxTicks) {
      view.close();
      info(`stopping after ${ticks} tick(s) (--max-ticks)`);
      return;
    }
    ticks++;
    const now = Date.now();
    const runId = `local-${now}`;
    rmSync(p.out, { recursive: true, force: true });
    keepRecentRuns(join(localBase(p.root), 'runs'), 20);
    const d = runPlan({
      configDir: root,
      stateDir: p.state,
      outDir: p.out,
      env: process.env,
      now,
      runId,
    });
    if (d.kind === 'attempt') {
      const title =
        loadWorkspace(root, p.state, SHIPPED_REGISTRY).stories?.stories.find(
          (s) => s.id === d.story,
        )?.title ?? '';
      const stage = view.attempt(d.story ?? '', title, d.model ?? '', d.rung ?? '', ticks);
      const key = d.key_env ? (process.env[d.key_env] ?? '') : '';
      try {
        await runGenerate({
          configDir: root,
          stateDir: p.state,
          workDir: p.work,
          outDir: p.out,
          key,
          now,
          env: { CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID },
        });
        stage('checking the patch');
        const scratch = join(p.out, 'workspace');
        cpSync(p.work, scratch, {
          recursive: true,
          filter: (src) => !src.endsWith('/node_modules'),
        });
        const prep = await runPrepare({ workDir: scratch, outDir: p.out, now });
        if (prep.verdict === 'ok') stage('running the tests in the sandbox');
        if (prep.verdict === 'ok')
          runTest({
            configDir: root,
            stateDir: p.state,
            workDir: scratch,
            outDir: p.out,
            env: process.env,
          });
      } catch (e) {
        // Publish sees what is missing and records it; the build goes on with the next step.
        view.close();
        warn(
          `this step broke off: ${redactKeys((e as Error).message.split('\n')[0] ?? '', { knownSecrets: key ? [key] : [] })}`,
        );
      }
    }
    const r = await runPublish({
      configDir: root,
      stateDir: p.state,
      workDir: p.work,
      outDir: p.out,
      now: Date.now(),
      pushRemote: false,
      keysPresent: keysPresent(
        loadWorkspace(root, p.state, SHIPPED_REGISTRY).registry,
        process.env,
      ),
      channels: channelsFrom(root, process.env),
      onContinue: () => undefined,
    });
    if (d.kind === 'attempt' || r.continue)
      view.result(r.summary, now, d.kind === 'attempt' ? (d.model ?? undefined) : undefined);
    // Keep this tick's artifacts (decision, answer, test output) for `simmer story` and debugging.
    cpSync(p.out, join(localBase(p.root), 'runs', runId), {
      recursive: true,
      filter: (src) => !src.includes(`${join(p.out, 'workspace')}`),
    });
    if (r.continue) continue;
    if (d.kind === 'attempt' && r.wake && !opts.noWait) {
      const until = Math.max(Date.parse(r.wake), Date.now() + 5_000);
      await view.wait(until, r.summary, (t) => sleepUnlessStopped(t, root));
      continue;
    }
    const waitMs = d.until ? Date.parse(d.until) - Date.now() : Infinity;
    // A per-minute window refills in seconds: wait it out even with --no-wait.
    if (d.kind === 'sleep' && d.until && (!opts.noWait || waitMs <= 5 * 60_000)) {
      const ms = Math.max(5_000, waitMs + 1_000);
      await view.wait(Date.now() + ms, waitReason(d.reason), (t) => sleepUnlessStopped(t, root));
      continue;
    }
    view.close();
    if (d.kind === 'done')
      ok(
        `all stories are done. Your code is in ${BRAND.localDir}/work (branch ${BRAND.workBranch}); the report is ${BRAND.localDir}/state/REPORT.md.`,
      );
    else if (d.kind === 'sleep' && d.until)
      warn(
        `resting until ${new Date(Date.parse(d.until)).toLocaleString('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit' })}: ${waitReason(d.reason)}. Run again then, or let the workflow wake it.`,
      );
    else warn(stopMessage(d.reason ?? d.kind));
    return;
  }
}

/** "tpm has no headroom until 2026-…Z" -> "tpm has no headroom": the countdown shows the time. */
function waitReason(reason: string | null | undefined): string {
  const words: Record<string, string> = {
    tpm: 'per-minute token limit',
    rpm: 'per-minute request limit',
    tpd: 'daily token limit',
    rpd: 'daily request limit',
  };
  return (reason ?? 'every usable model is resting')
    .replace(/\s*until \d{4}-\S+/g, '')
    .replace(/^sleeping:?\s*/, '')
    .replace(
      /\b(tpm|rpm|tpd|rpd) has no headroom\b/g,
      (_m, k: string) => `the ${words[k]} is used up`,
    );
}

function keepRecentRuns(dir: string, keep: number): void {
  if (!existsSync(dir)) return;
  const runs = readdirSync(dir).sort();
  for (const old of runs.slice(0, Math.max(0, runs.length - keep + 1)))
    rmSync(join(dir, old), { recursive: true, force: true });
}

/** The line printed when a local run stops for a reason other than quota or being done. */
export function stopMessage(reason: string): string {
  const r = reason.replace(/^(?:stopped:\s*)+/, '');
  if (/awaiting approval/.test(r) && process.env[`${BRAND.envPrefix}APP`] === '1')
    return 'the plan is not approved yet. Type /start, then /run.';
  if (/awaiting approval/.test(r))
    return `the plan is not approved yet. Review it, then run \`${BRAND.bin} start --no-dispatch\` and run again.`;
  return `stopped: ${r}`;
}

/** Files a local build shares with the app: its output, its process id, and a stop request. */
export function runFiles(root: string): { log: string; pid: string; stop: string } {
  const base = localBase(root);
  return { log: join(base, 'run.log'), pid: join(base, 'run.pid'), stop: join(base, 'run.stop') };
}

export function stopFile(root: string): string {
  return runFiles(root).stop;
}

/** Is this process alive (and, on Linux, still a Simmer run)? */
export function buildAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return cmd.includes('run') && cmd.includes('--events');
  } catch {
    return true;
  }
}

/** The process id of a local build running in this repo, if there is one. */
export function runningBuild(root: string): number | null {
  const f = runFiles(root).pid;
  if (!existsSync(f)) return null;
  const pid = Number(readFileSync(f, 'utf8').trim());
  return pid && buildAlive(pid) ? pid : null;
}
