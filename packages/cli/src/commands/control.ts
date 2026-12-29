import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFiles, runningBuild } from './run.ts';
import {
  BRAND,
  dailyCapacity,
  estimate,
  type Estimate,
  formatEstimate,
  observations,
  paidTokenPrice,
  renderReport,
  resetsTonight,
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
import { ensureWorktrees, pushState, repoRoot, repoSecretNames } from '../repo.ts';
import { termWidth, wrap } from '../tui/term.ts';
import { c, CliError, heading, info, ok, warn } from '../ui.ts';

export function openWorkspace(cwd?: string): { root: string; ws: Workspace; statePath: string } {
  const root = repoRoot(cwd);
  loadDotEnv(root);
  const p = ensureWorktrees(root, { create: false });
  return { root, ws: loadWorkspace(root, p.state, SHIPPED_REGISTRY), statePath: p.state };
}

export interface KeySource {
  keys: string[];
  /** Where the provider list came from, for the user. */
  source: 'repo secrets' | 'this shell' | 'assumed';
}

/** Providers with a key: the repo's secrets when gh can list them, else this shell, else all free ones. */
export function providerKeys(root: string, ws: Workspace): KeySource {
  const names = repoSecretNames(root);
  if (names) {
    const keys = ws.registry
      .filter((p) => p.key_env !== null && names.includes(p.key_env))
      .map((p) => p.id);
    if (keys.length) return { keys, source: 'repo secrets' };
  }
  const env = keysPresent(ws.registry, process.env);
  if (env.length) return { keys: env, source: 'this shell' };
  return {
    keys: ws.registry
      .filter((p) => p.kind === 'free_api' && p.routable && p.key_env !== null)
      .map((p) => p.id),
    source: 'assumed',
  };
}

export function currentEstimate(ws: Workspace, now: number, keys: string[]): Estimate {
  if (!ws.stories)
    throw new CliError(`no plan yet. Run \`${BRAND.bin} plan "<what to build>"\` first.`);
  const v = velocity(observations(ws.stories.stories));
  const cap = dailyCapacity(
    ws.registry,
    ws.ledger,
    ws.config,
    keys,
    Math.max(2000, v.tokens.S.median / 2),
    8 * 60,
  );
  return estimate({
    stories: ws.stories.stories,
    velocity: v,
    capacity: cap,
    config: ws.config,
    now,
    paidUsdPerToken: paidTokenPrice(ws.registry, ws.config, keys),
  });
}

export function runEta(opts: { cwd?: string; now?: number }): void {
  const { root, ws } = openWorkspace(opts.cwd);
  const k = providerKeys(root, ws);
  const e = currentEstimate(ws, opts.now ?? Date.now(), k.keys);
  heading('Estimate');
  for (const l of wrap(formatEstimate(e, ws.config.schedule.timezone), termWidth() - 2))
    console.log(l);
  info(c.dim(`providers counted (${k.source}): ${k.keys.join(', ')}`));
  if (ws.config.privacy.private_code) {
    info(c.dim('privacy.private_code is on: providers that may train on inputs are left out.'));
  }
  if (e.firstNight.length) info(`A sensible first night: ${e.firstNight.join(', ')}.`);
  const tz = ws.config.schedule.timezone;
  for (const r of resetsTonight(ws.registry, k.keys, ws.config, opts.now ?? Date.now())) {
    const at = new Date(r.at).toLocaleTimeString('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
    });
    info(`${r.provider} resets at ${at}, inside the night: tonight gets two days of its quota.`);
  }
}

export function runReport(opts: { cwd?: string; now?: number }): void {
  const { root, ws, statePath } = openWorkspace(opts.cwd);
  const existing = readText(join(statePath, STATE_FILES.report));
  if (existing) {
    console.log(existing);
    return;
  }
  if (!ws.stories) throw new CliError('no plan and no report yet.');
  const now = opts.now ?? Date.now();
  const e = currentEstimate(ws, now, providerKeys(root, ws).keys);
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
  // git() with allowFail turns a failure into '', which used to read as success.
  try {
    git(root, [
      'push',
      '-q',
      'origin',
      `${BRAND.stateBranch}:${BRAND.stateBranch}`,
      `${BRAND.workBranch}:${BRAND.workBranch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}

function dispatch(root: string): boolean {
  try {
    execFileSync('gh', ['workflow', 'run', `${BRAND.workflowPrefix}tick.yml`], {
      cwd: root,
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
  const { root, ws, statePath } = openWorkspace(opts.cwd);
  if (!ws.stories)
    throw new CliError(`no plan yet. Run \`${BRAND.bin} plan "<what to build>"\` first.`);
  const e = currentEstimate(ws, now, providerKeys(root, ws).keys);
  heading('Before you start');
  for (const l of wrap(formatEstimate(e, ws.config.schedule.timezone), termWidth() - 2))
    console.log(l);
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
  if (dispatch(root)) ok('first tick dispatched. Go to sleep.');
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
  const { root, ws, statePath } = openWorkspace(opts.cwd);
  // A build running on this machine is asked to stop between steps. Its state is not touched
  // here: two writers on the state branch at once would race.
  const local = runningBuild(root);
  if (local) {
    writeFileSync(runFiles(root).stop, String(Date.now()));
    ok(`the build running here (process ${local}) stops after its current step.`);
    return;
  }
  setStopped(statePath, ws, true, opts.reason ?? `${BRAND.bin} stop`, opts.now ?? Date.now());
  commit(statePath, 'stop: kill switch set');
  if (!opts.noPush && pushState(root) === false) return;
  ok('stopped: the chain halts at the next tick. `simmer resume` continues it.');
}

export function runResume(opts: { cwd?: string; now?: number; noDispatch?: boolean }): void {
  const { root, ws, statePath } = openWorkspace(opts.cwd);
  setStopped(statePath, ws, false, null, opts.now ?? Date.now());
  commit(statePath, 'resume: kill switch cleared');
  if (opts.noDispatch) return;
  if (pushState(root) === false) return;
  if (dispatch(root)) ok('resumed; a tick is running');
  else ok('resumed; the next scheduled tick continues the build');
}
