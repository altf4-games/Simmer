import { emitKeypressEvents } from 'node:readline';
import { BRAND, type Estimate, progress, type Story } from '@simmer/core';
import { commit, saveState, type Workspace } from '@simmer/actions';
import { githubRepo, pushState, repoRoot } from '../repo.ts';
import { box, clock, glyph, relative, rule, type Status } from '../tui/components.ts';
import { renderDashboard, storyStatus, type DashboardModel } from '../tui/dashboard.ts';
import { LiveRegion, restoreCursorOnExit } from '../tui/live.ts';
import { padEnd, termWidth, theme, truncate, wrap } from '../tui/term.ts';
import { CliError, hint, info, ok } from '../ui.ts';
import { VERSION } from '../version.ts';
import { currentEstimate, openWorkspace, providerKeys } from './control.ts';

export function model(root: string, ws: Workspace, now: number, keys: string[]): DashboardModel {
  let e: Estimate | null = null;
  if (ws.stories) {
    try {
      e = currentEstimate(ws, now, keys);
    } catch {
      e = null;
    }
  }
  return {
    repo: githubRepo(root),
    version: VERSION,
    config: ws.config,
    state: ws.state,
    stories: ws.stories?.stories ?? [],
    ledger: ws.ledger,
    registry: ws.registry,
    estimate: e,
    keys,
    now,
  };
}

/** Machine-readable status for scripts and status bars. */
export function statusJson(m: DashboardModel): Record<string, unknown> {
  const p = progress(m.stories);
  return {
    repo: m.repo,
    stopped: m.state.kill_switch.stopped,
    stop_reason: m.state.kill_switch.reason,
    next_wake: m.state.next_wake,
    next_wake_reason: m.state.next_wake_reason,
    last_tick_at: m.state.last_tick_at,
    stories: { total: p.total, passed: p.passed, parked: p.parked, pending: p.pending },
    current: m.stories.find((s) => s.status === 'in_progress')?.id ?? null,
    estimate: m.estimate
      ? {
          p50: m.estimate.p50Finish ? new Date(m.estimate.p50Finish).toISOString() : null,
          p80: m.estimate.p80Finish ? new Date(m.estimate.p80Finish).toISOString() : null,
          nights_p50: m.estimate.nightsP50,
          nights_p80: m.estimate.nightsP80,
          confidence: m.estimate.confidence,
          usd: m.estimate.usd,
        }
      : null,
    pr_url: m.state.pr_url,
    needs_you: m.state.notes.filter((n) => n.level === 'action').map((n) => n.text),
  };
}

export function runStatus(opts: { cwd?: string; now?: number; json?: boolean }): void {
  const now = opts.now ?? Date.now();
  const { root, ws } = openWorkspace(opts.cwd);
  const m = model(root, ws, now, providerKeys(root, ws).keys);
  if (opts.json) {
    console.log(JSON.stringify(statusJson(m), null, 2));
    return;
  }
  console.log(renderDashboard(theme(), m, termWidth()).join('\n'));
}

/**
 * Live dashboard. Redraws every second for the spinner and clocks, re-reads the state branch every
 * `refreshSeconds` (fetching from GitHub), and takes single-key commands.
 */
export async function runWatch(opts: { cwd?: string; refreshSeconds?: number }): Promise<void> {
  const out = process.stdout;
  if (!out.isTTY) {
    runStatus(opts);
    return;
  }
  const live = new LiveRegion(out);
  restoreCursorOnExit(out);
  let { root, ws } = openWorkspace(opts.cwd);
  let keys = providerKeys(root, ws).keys;
  let loadedAt = Date.now();
  let frame = 0;
  let flash = '';
  const refresh = () => {
    try {
      ({ root, ws } = openWorkspace(opts.cwd));
      keys = providerKeys(root, ws).keys;
      loadedAt = Date.now();
      flash = '';
    } catch (e) {
      flash = `refresh failed: ${(e as Error).message}`;
    }
  };
  // The estimate is a few hundred simulations: cache the model between spinner frames.
  let cached: DashboardModel | null = null;
  let cachedAt = 0;
  const drawCached = () => {
    const now = Date.now();
    if (!cached || now - cachedAt > 5000) {
      cached = model(root, ws, now, keys);
      cachedAt = now;
    }
    const lines = renderDashboard(
      theme(),
      { ...cached, now, frame: frame++, interactive: true },
      termWidth(out),
    );
    const th = theme();
    lines.push(
      `  ${th.muted(`state read ${relative(loadedAt, now)}`)}${flash ? `  ${th.fail(flash)}` : ''}`,
    );
    live.render(lines);
  };
  drawCached();
  const tick = setInterval(drawCached, 120);
  const reload = setInterval(
    () => {
      refresh();
      cached = null;
    },
    (opts.refreshSeconds ?? 60) * 1000,
  );

  await new Promise<void>((resolve) => {
    const stdin = process.stdin;
    const finish = () => {
      clearInterval(tick);
      clearInterval(reload);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      live.done();
      resolve();
    };
    if (!stdin.isTTY) return;
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('keypress', (_s: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.name === 'q' || key.name === 'escape' || (key.ctrl && key.name === 'c')) finish();
      else if (key.name === 'r') {
        flash = 'refreshing…';
        drawCached();
        refresh();
        cached = null;
      } else if (key.name === 'l') {
        live.clear();
        for (const l of timeline(ws).slice(-15)) console.log(l);
        console.log('');
      } else if (key.name === 's') flash = `to stop the chain, quit and run ${BRAND.bin} stop`;
    });
  });
}

const ATTEMPT_STATUS: Record<Story['attempts'][number]['result'], Status> = {
  pass: 'pass',
  fail: 'fail',
  malformed: 'fail',
  blocked: 'block',
  parked: 'park',
  error: 'info',
};
export const attemptStatus = (r: Story['attempts'][number]['result']): Status => ATTEMPT_STATUS[r];

// ---- timeline ---------------------------------------------------------------------------------

interface Event {
  at: number;
  status: Status;
  text: string;
}

export function events(ws: Workspace): Event[] {
  const ev: Event[] = [];
  const model = (m: string) => m.split('/').slice(1).join('/') || m;
  for (const s of ws.stories?.stories ?? []) {
    for (const a of s.attempts) {
      if (!a.at) continue;
      const status: Status = attemptStatus(a.result);
      const what =
        a.result === 'pass'
          ? `passed${a.commit ? ` · ${a.commit.slice(0, 7)}` : ''}`
          : a.result === 'fail'
            ? `failed ${a.tests_failed.length || ''} test${a.tests_failed.length === 1 ? '' : 's'}`.replace(
                '  ',
                ' ',
              )
            : a.result === 'malformed'
              ? 'answer was not a valid patch'
              : a.result === 'blocked'
                ? 'patch blocked by a safety check'
                : a.result === 'parked'
                  ? `asked to park: ${(a.failure_excerpt ?? '').replace(/^PARK:\s*/, '')}`
                  : 'call did not complete';
      const tok = a.tokens_in + a.tokens_out;
      ev.push({
        at: Date.parse(a.at),
        status,
        text: `${s.id} ${what} · ${model(a.model)} · ${(tok / 1000).toFixed(1)}k tokens`,
      });
    }
  }
  for (const n of ws.state.notes) {
    ev.push({
      at: Date.parse(n.at),
      status: n.level === 'action' ? 'block' : n.level === 'warn' ? 'fail' : 'info',
      text: n.text,
    });
  }
  return ev.sort((a, b) => a.at - b.at);
}

export function timeline(ws: Workspace, limit = 200): string[] {
  const th = theme();
  const tz = ws.config.schedule.timezone;
  const out: string[] = [];
  let day = '';
  const w = termWidth();
  for (const e of events(ws).slice(-limit)) {
    const d = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(e.at);
    if (d !== day) {
      out.push('', rule(th, d, w));
      day = d;
    }
    out.push(`  ${th.muted(clock(e.at, tz))}  ${glyph(th, e.status)} ${truncate(e.text, w - 12)}`);
  }
  return out;
}

export function runLog(opts: { cwd?: string; limit?: number; json?: boolean }): void {
  const { ws } = openWorkspace(opts.cwd);
  if (opts.json) {
    console.log(
      JSON.stringify(
        events(ws).map((e) => ({ ...e, at: new Date(e.at).toISOString() })),
        null,
        2,
      ),
    );
    return;
  }
  const lines = timeline(ws, opts.limit ?? 200);
  if (!lines.length) console.log(theme().muted('  nothing has happened yet'));
  else console.log(lines.join('\n'));
}

// ---- one story --------------------------------------------------------------------------------

function findStory(ws: Workspace, id: string): Story {
  if (!ws.stories)
    throw new CliError(`no plan yet. Run \`${BRAND.bin} plan "<what to build>"\` first.`);
  const want = id.toUpperCase().replace(/^(\d)/, 'S$1');
  const s = ws.stories.stories.find((x) => x.id.toUpperCase() === want);
  if (!s)
    throw new CliError(
      `no story ${id}. Stories: ${ws.stories.stories.map((x) => x.id).join(', ')}`,
    );
  return s;
}

export function runStory(opts: { cwd?: string; id: string; now?: number }): void {
  const { ws } = openWorkspace(opts.cwd);
  const s = findStory(ws, opts.id);
  const th = theme();
  const w = termWidth();
  const tz = ws.config.schedule.timezone;
  const st = storyStatus(s);
  const label: Record<Status, string> = {
    pass: 'passed',
    fail: 'failing',
    block: 'blocked',
    park: 'parked',
    wait: 'waiting',
    run: 'in progress',
    todo: 'to do',
    split: 'split',
    info: '',
  };
  const head = [
    `${glyph(th, st)} ${th.bold(label[st])}${s.size_class ? th.muted(` · size ${s.size_class}`) : ''}${s.depends_on.length ? th.muted(` · after ${s.depends_on.join(', ')}`) : ''}`,
    ...(s.description ? ['', ...wrap(s.description, w - 6)] : []),
    ...(s.park_reason ? ['', th.park(`parked: ${s.park_reason}`)] : []),
  ];
  console.log(box(th, head, { width: w, title: `${th.bold(s.id)} ${s.title}` }).join('\n'));
  console.log('');
  console.log(rule(th, 'Acceptance tests (frozen)', w));
  for (const a of s.acceptance) console.log(`  ${th.muted('·')} ${a}`);
  const kids = ws.stories?.stories.filter((x) => x.parent === s.id) ?? [];
  if (kids.length) {
    console.log('');
    console.log(rule(th, 'Split into', w));
    for (const k of kids) console.log(`  ${glyph(th, storyStatus(k))} ${th.bold(k.id)} ${k.title}`);
  }
  console.log('');
  console.log(rule(th, `Attempts ${s.attempts.length}`, w));
  if (!s.attempts.length) console.log(th.muted('  none yet'));
  for (const [i, a] of s.attempts.entries()) {
    const st2: Status = attemptStatus(a.result);
    const when = a.at ? `${clock(Date.parse(a.at), tz)} ` : '';
    console.log(
      `  ${glyph(th, st2)} ${padEnd(th.bold(`#${i + 1}`), 4)} ${th.muted(when)}${a.result.padEnd(9)} ${th.muted(`${a.model} · ${a.rung} · ${a.tokens_in}+${a.tokens_out} tokens${a.usd ? ` · $${a.usd.toFixed(4)}` : ''}`)}`,
    );
    if (a.tests_failed.length)
      console.log(`       ${th.fail(truncate(a.tests_failed.join(', '), w - 10))}`);
    if (a.failure_excerpt && i === s.attempts.length - 1 && a.result !== 'pass') {
      for (const l of a.failure_excerpt.split('\n').slice(0, 12))
        console.log(`       ${th.muted('│')} ${truncate(l, w - 12)}`);
    }
  }
  console.log('');
  if (s.status === 'parked' && s.park_reason?.startsWith('the test may be wrong')) {
    info(
      `If the test is wrong, fix it on the ${BRAND.workBranch} branch (it is frozen only for the models), commit, then:`,
    );
    hint(`${BRAND.bin} retry ${s.id}`);
  } else if (s.status === 'parked') hint(`${BRAND.bin} retry ${s.id}`);
  else if (s.status === 'pending' || s.status === 'in_progress') hint(`${BRAND.bin} skip ${s.id}`);
}

/** Put a parked (or failing) story back in the queue with a clean slate on the ladder. */
export function runRetry(opts: { cwd?: string; id: string; noPush?: boolean }): void {
  const { ws, statePath } = openWorkspace(opts.cwd);
  const s = findStory(ws, opts.id);
  if (s.status === 'passed') throw new CliError(`${s.id} already passed.`);
  if (s.status === 'split') throw new CliError(`${s.id} was split; retry its parts instead.`);
  s.status = 'pending';
  s.park_reason = null;
  // Keep the history; the ladder (and its per-story caps) count only attempts from here on.
  s.retry_from = s.attempts.length;
  // A wait that came from a blocked queue no longer holds: the queue just changed. Quota and cap
  // waits stay.
  if (/^(?:sleeping until \S+: )?blocked\b/.test(ws.state.next_wake_reason ?? '')) {
    ws.state.next_wake = null;
    ws.state.next_wake_reason = null;
  }
  saveState(statePath, {
    stories: ws.stories,
    ledger: ws.ledger,
    state: ws.state,
    progress: ws.progress,
  });
  commit(statePath, `retry: ${s.id} back in the queue`);
  if (!opts.noPush) pushState(repoRoot(opts.cwd));
  ok(`${s.id} is back in the queue; the ladder starts again from the first rung`);
}

/** Park a story by hand. Stories that depend on it wait; independent ones continue. */
export function runSkip(opts: { cwd?: string; id: string; reason?: string }): void {
  const { ws, statePath } = openWorkspace(opts.cwd);
  const s = findStory(ws, opts.id);
  if (s.status === 'passed') throw new CliError(`${s.id} already passed.`);
  s.status = 'parked';
  s.park_reason = opts.reason ?? 'skipped by you';
  saveState(statePath, {
    stories: ws.stories,
    ledger: ws.ledger,
    state: ws.state,
    progress: ws.progress,
  });
  commit(statePath, `skip: ${s.id} parked by hand`);
  pushState(repoRoot(opts.cwd));
  const blocked =
    ws.stories?.stories.filter((x) => x.depends_on.includes(s.id)).map((x) => x.id) ?? [];
  ok(`${s.id} parked${blocked.length ? `; ${blocked.join(', ')} wait on it` : ''}`);
}
