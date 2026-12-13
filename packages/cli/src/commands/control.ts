import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  BRAND,
  dailyCapacity,
  findModel,
  admit,
  estimate,
  type Estimate,
  formatEstimate,
  observations,
  progress,
  renderReport,
  SHIPPED_REGISTRY,
  velocity,
} from '@simmer/core';
import {
  commit,
  git,
  keysPresent,
  loadWorkspace,
  readText,
  saveState,
  STATE_FILES,
  type Workspace,
} from '@simmer/actions';
import { loadDotEnv } from '../env.ts';
import { ensureWorktrees, repoRoot } from '../repo.ts';
import { c, CliError, heading, info, ok, warn } from '../ui.ts';

function open(cwd?: string): { root: string; ws: Workspace; statePath: string } {
  const root = repoRoot(cwd);
  loadDotEnv(root);
  const p = ensureWorktrees(root, { create: false });
  return { root, ws: loadWorkspace(root, p.state, SHIPPED_REGISTRY), statePath: p.state };
}

export function currentEstimate(
  ws: Workspace,
  now: number,
): { e: Estimate; keys: string[]; assumed: boolean } {
  if (!ws.stories)
    throw new CliError(`no plan yet. Run \`${BRAND.bin} plan "<what to build>"\` first.`);
  let keys = keysPresent(ws.registry, process.env);
  const assumed = keys.length === 0;
  if (assumed)
    keys = ws.registry
      .filter((p) => p.kind === 'free_api' && p.routable && p.key_env !== null)
      .map((p) => p.id);
  const v = velocity(observations(ws.stories.stories));
  const cap = dailyCapacity(
    ws.registry,
    ws.ledger,
    ws.config,
    keys,
    Math.max(2000, v.tokens.S.median / 2),
    8 * 60,
  );
  return {
    e: estimate({
      stories: ws.stories.stories,
      velocity: v,
      capacity: cap,
      config: ws.config,
      now,
    }),
    keys,
    assumed,
  };
}

export function runEta(opts: { cwd?: string; now?: number }): void {
  const { ws } = open(opts.cwd);
  const { e, keys, assumed } = currentEstimate(ws, opts.now ?? Date.now());
  heading('Estimate');
  console.log(formatEstimate(e, ws.config.schedule.timezone));
  info(
    c.dim(
      `providers counted: ${keys.join(', ')}${assumed ? ' (no keys in this shell, so every free provider is assumed to be set up as a repo secret)' : ''}`,
    ),
  );
  if (e.firstNight.length) info(`A sensible first night: ${e.firstNight.join(', ')}.`);
}

export function runStatus(opts: { cwd?: string; now?: number }): void {
  const now = opts.now ?? Date.now();
  const { ws } = open(opts.cwd);
  const tz = ws.config.schedule.timezone;
  const when = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleString('en-GB', {
          timeZone: tz,
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : 'never';
  heading(`${BRAND.name} status`);
  if (ws.state.kill_switch.stopped)
    warn(`stopped: ${ws.state.kill_switch.reason ?? 'no reason recorded'}`);
  if (ws.stories) {
    const pr = progress(ws.stories.stories);
    info(`stories: ${pr.passed} passed, ${pr.parked} parked, ${pr.pending} to go (of ${pr.total})`);
  } else info('no plan yet');
  info(
    `last tick: ${when(ws.state.last_tick_at)}; ticks tonight: ${ws.state.counters.ticks_tonight}; nights: ${ws.state.counters.nights}`,
  );
  if (ws.state.next_wake && Date.parse(ws.state.next_wake) > now)
    info(`sleeping until ${when(ws.state.next_wake)}: ${ws.state.next_wake_reason ?? ''}`);
  if (ws.state.pr_url) info(`pull request: ${ws.state.pr_url}`);

  heading('Quota');
  if (ws.ledger.rows.length === 0) info('no calls recorded yet');
  for (const row of ws.ledger.rows) {
    const ref = findModel(ws.registry, `${row.provider}/${row.model}`);
    const a = ref
      ? admit(ws.ledger, { provider: ref.provider, model: ref.model }, { tokens: 1 }, now)
      : null;
    const until =
      a && !a.ok && a.kind === 'wait'
        ? a.until
        : row.exhausted_until
          ? Date.parse(row.exhausted_until)
          : null;
    const label = `${row.provider}/${row.model}`.padEnd(46);
    const st = row.status === 'ok' ? '' : c.yellow(` [${row.status}]`);
    if (until && until > now)
      info(`${label} exhausted until ${when(new Date(until).toISOString())}${st}`);
    else info(`${label} available${st}`);
  }
  const notes = ws.state.notes.filter((n) => n.level !== 'info').slice(-5);
  if (notes.length) {
    heading('Needs attention');
    for (const n of notes) info(`${n.level === 'action' ? c.red('!') : c.yellow('-')} ${n.text}`);
  }
}

export function runReport(opts: { cwd?: string; now?: number }): void {
  const { ws, statePath } = open(opts.cwd);
  const existing = readText(join(statePath, STATE_FILES.report));
  if (existing) {
    console.log(existing);
    return;
  }
  if (!ws.stories) throw new CliError('no plan and no report yet.');
  const now = opts.now ?? Date.now();
  const { e } = currentEstimate(ws, now);
  console.log(
    renderReport({
      stories: ws.stories.stories,
      ledger: ws.ledger,
      state: ws.state,
      night: ws.state.night_id ?? 'not started',
      now: new Date(now).toISOString(),
      etaLine: formatEstimate(e, ws.config.schedule.timezone),
      prUrl: ws.state.pr_url,
      timezone: ws.config.schedule.timezone,
    }),
  );
}

function setStopped(
  statePath: string,
  ws: Workspace,
  stopped: boolean,
  reason: string | null,
  now: number,
): void {
  ws.state.kill_switch = { stopped, reason, at: new Date(now).toISOString() };
  if (!stopped) {
    ws.state.next_wake = null;
    ws.state.next_wake_reason = null;
  }
  saveState(statePath, {
    stories: ws.stories,
    ledger: ws.ledger,
    state: ws.state,
    progress: ws.progress,
  });
}

function pushBranches(root: string): boolean {
  const out = git(
    root,
    [
      'push',
      '-q',
      'origin',
      `${BRAND.stateBranch}:${BRAND.stateBranch}`,
      `${BRAND.workBranch}:${BRAND.workBranch}`,
    ],
    { allowFail: true },
  );
  return !/error|rejected/i.test(out);
}

function dispatch(): boolean {
  try {
    execFileSync('gh', ['workflow', 'run', `${BRAND.workflowPrefix}tick.yml`], {
      stdio: 'ignore',
      timeout: 30_000,
    });
    return true;
  } catch {
    return false;
  }
}

export function runStart(opts: { cwd?: string; now?: number; noDispatch?: boolean }): void {
  const now = opts.now ?? Date.now();
  const { root, ws, statePath } = open(opts.cwd);
  if (!ws.stories)
    throw new CliError(`no plan yet. Run \`${BRAND.bin} plan "<what to build>"\` first.`);
  const { e } = currentEstimate(ws, now);
  heading('Before you start');
  console.log(formatEstimate(e, ws.config.schedule.timezone));
  if (ws.config.policy === 'free_only')
    info(c.dim('policy free_only: no paid API or subscription will be used.'));
  else
    info(
      `policy ${ws.config.policy}: paid calls are capped at $${ws.config.budget.per_night_usd}/night and $${ws.config.budget.total_usd} in total.`,
    );
  setStopped(statePath, ws, false, null, now);
  commit(statePath, 'start: plan approved');
  ok('plan approved');
  if (opts.noDispatch) return;
  if (pushBranches(root)) ok(`pushed ${BRAND.stateBranch} and ${BRAND.workBranch}`);
  else
    warn(
      `could not push ${BRAND.stateBranch}/${BRAND.workBranch}; push them, then the next scheduled tick starts the build`,
    );
  if (dispatch()) ok('first tick dispatched. Go to sleep.');
  else
    info(
      `Start the first tick from the Actions tab (workflow ${BRAND.workflowPrefix}tick), or wait for the next scheduled run.`,
    );
}

export function runStop(opts: {
  cwd?: string;
  reason?: string;
  now?: number;
  noPush?: boolean;
}): void {
  const { root, ws, statePath } = open(opts.cwd);
  setStopped(statePath, ws, true, opts.reason ?? `${BRAND.bin} stop`, opts.now ?? Date.now());
  commit(statePath, 'stop: kill switch set');
  if (!opts.noPush) pushBranches(root);
  ok('stopped: the chain halts at the next tick. `simmer resume` continues it.');
}

export function runResume(opts: { cwd?: string; now?: number; noDispatch?: boolean }): void {
  const { root, ws, statePath } = open(opts.cwd);
  setStopped(statePath, ws, false, null, opts.now ?? Date.now());
  commit(statePath, 'resume: kill switch cleared');
  if (opts.noDispatch) return;
  pushBranches(root);
  if (dispatch()) ok('resumed; a tick is running');
  else ok('resumed; the next scheduled tick continues the build');
}
