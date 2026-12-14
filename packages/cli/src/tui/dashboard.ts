import {
  admit,
  eligible,
  BRAND,
  type Config,
  effectiveLimits,
  type Estimate,
  findRow,
  type Ledger,
  progress,
  type Registry,
  remaining,
  type State,
  type Story,
} from '@simmer/core';
import {
  box,
  clock,
  duration,
  glyph,
  hints,
  kv,
  meter,
  relative,
  rule,
  SIMMER_VERBS,
  spinnerFrame,
  type Status,
} from './components.ts';
import { padEnd, type Theme, truncate, width } from './term.ts';

export interface DashboardModel {
  repo: string | null;
  version: string;
  config: Config;
  state: State;
  stories: Story[];
  ledger: Ledger;
  registry: Registry;
  estimate: Estimate | null;
  keys: string[];
  now: number;
  /** Animation frame for the spinner (watch mode). */
  frame?: number;
  /** Footer key hints; omitted in one-shot output. */
  interactive?: boolean;
}

export function storyStatus(s: Story): Status {
  switch (s.status) {
    case 'passed':
      return 'pass';
    case 'parked':
      return 'park';
    case 'split':
      return 'split';
    case 'in_progress': {
      const last = s.attempts.at(-1);
      if (last?.result === 'blocked') return 'block';
      if (last && last.result !== 'pass' && last.result !== 'error') return 'fail';
      return 'run';
    }
    default:
      return 'todo';
  }
}

function storyNote(t: Theme, s: Story): string {
  const real = s.attempts.filter((a) => a.result !== 'error');
  const last = s.attempts.at(-1);
  const model = (m: string) => m.split('/').pop() || m;
  switch (s.status) {
    case 'passed': {
      const pass = s.attempts.find((a) => a.result === 'pass');
      return t.muted(
        `${real.length === 1 ? 'first try' : `${real.length} tries`}${pass ? ` · ${model(pass.model)}` : ''}`,
      );
    }
    case 'parked':
      return t.park(s.park_reason ?? 'parked');
    case 'split':
      return t.muted('split into smaller stories');
    case 'in_progress':
      return last
        ? t.muted(
            `${real.length} ${real.length === 1 ? 'try' : 'tries'} · last ${last.result} on ${model(last.model)}`,
          )
        : t.muted('starting');
    default:
      return s.depends_on.length ? t.muted(`after ${s.depends_on.join(', ')}`) : '';
  }
}

/** The night as a strip of hour cells from night_starts to stop_before, marking what happened. */
export function nightStrip(t: Theme, m: DashboardModel, cells: number): string {
  const tz = m.config.schedule.timezone;
  const [sh, sm] = m.config.schedule.night_starts.split(':').map(Number) as [number, number];
  const [eh, em] = m.config.schedule.stop_before.split(':').map(Number) as [number, number];
  let span = (eh * 60 + em - (sh * 60 + sm) + 24 * 60) % (24 * 60) || 24 * 60;
  // Start of the current or most recent night, in absolute time.
  const local = new Date(m.now).toLocaleString('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
  const [lh, lm] = local.split(':').map(Number) as [number, number];
  const sinceStart = (lh * 60 + lm - (sh * 60 + sm) + 24 * 60) % (24 * 60);
  const start = m.now - sinceStart * 60_000;
  span = Math.max(span, 60);
  const passes = m.stories
    .flatMap((s) => s.attempts)
    .flatMap((a) => (a.at ? [{ result: a.result, t: Date.parse(a.at) }] : []))
    .filter((a) => a.t >= start);
  const out: string[] = [];
  for (let i = 0; i < cells; i++) {
    const a = start + (i / cells) * span * 60_000;
    const b = start + ((i + 1) / cells) * span * 60_000;
    const here = passes.filter((p) => p.t >= a && p.t < b);
    const u = t.unicode;
    if (a > m.now) out.push(t.muted(u ? '·' : '.'));
    else if (here.some((p) => p.result === 'pass')) out.push(t.pass(u ? '█' : '#'));
    else if (here.some((p) => p.result === 'blocked')) out.push(t.block(u ? '▆' : '!'));
    else if (here.some((p) => p.result !== 'error')) out.push(t.fail(u ? '▃' : '='));
    else if (m.state.next_wake && Date.parse(m.state.next_wake) > a)
      out.push(t.wait(u ? '▁' : '_'));
    else out.push(t.muted(u ? '▁' : '_'));
  }
  const now = Math.floor(((m.now - start) / (span * 60_000)) * cells);
  if (now >= 0 && now < cells) out[now] = t.brand(t.unicode ? '▲' : '^');
  return `${t.muted(m.config.schedule.night_starts)} ${out.join('')} ${t.muted(m.config.schedule.stop_before)}`;
}

interface QuotaRow {
  label: string;
  fraction: number | null;
  note: string;
}

export function quotaRows(t: Theme, m: DashboardModel): QuotaRow[] {
  const rows: QuotaRow[] = [];
  const tz = m.config.schedule.timezone;
  // Why a model would not be routed, other than its quota (privacy, strength, size). A key that is
  // missing is checked separately so the reason can say so plainly.
  const notUsed = new Map<string, string>();
  for (const e of eligible(m.registry, m.config, {
    tier: 'implementer',
    kinds: ['free_api'],
    tokens: 0,
    minStrength: 1,
    preferStrongest: false,
    keysPresent: m.registry.map((p) => p.id),
  }).excluded) {
    const i = e.indexOf(': ');
    const why = e.slice(i + 2);
    notUsed.set(e.slice(0, i), /may train/.test(why) ? 'may train on your code' : why);
  }
  for (const p of m.registry) {
    if (!p.routable || p.kind !== 'free_api') continue;
    const used = new Set(m.ledger.rows.filter((r) => r.provider === p.id).map((r) => r.model));
    if (!m.keys.includes(p.id) && !used.size) continue;
    // With many models (OpenRouter's free list), show the ones actually used.
    const models = p.models.filter((x) => x.routable && (used.size === 0 || used.has(x.id)));
    const reasons = models.map((x) =>
      !m.keys.includes(p.id) ? 'no key' : notUsed.get(`${p.id}/${x.id}`),
    );
    // A provider that is off entirely gets one row, not one per model.
    if (models.length > 1 && reasons.every((r) => r && r === reasons[0])) {
      rows.push({ label: p.id, fraction: null, note: t.muted(`not used: ${reasons[0]}`) });
      continue;
    }
    for (const model of models) {
      const h = { provider: p, model };
      const a = admit(m.ledger, h, { tokens: 1 }, m.now);
      // Of the daily limits, show the one closest to running out.
      let daily: { name: string; size: number } | null = null;
      let left: number | null = null;
      let fraction: number | null = null;
      for (const l of effectiveLimits(h, findRow(m.ledger, h))) {
        if (l.name !== 'tpd' && l.name !== 'rpd') continue;
        const r = remaining(m.ledger, h, l.name, m.now);
        if (r === null || l.size <= 0) continue;
        if (fraction === null || r / l.size < fraction) {
          daily = l;
          left = r;
          fraction = r / l.size;
        }
      }
      const label = `${p.id} ${t.muted('·')} ${model.id.split('/').pop()}`;
      const why = !m.keys.includes(p.id) ? 'no key' : notUsed.get(`${p.id}/${model.id}`);
      if (why) rows.push({ label, fraction: null, note: t.muted(`not used: ${why}`) });
      else if (!a.ok && a.kind === 'removed')
        rows.push({ label, fraction: 0, note: t.block('looks removed from the free tier') });
      else if (!a.ok && a.until)
        rows.push({
          label,
          fraction: 0,
          note: t.wait(`back ${relative(a.until, m.now)} (${clock(a.until, tz)})`),
        });
      else if (fraction !== null && daily && left !== null)
        rows.push({
          label,
          fraction,
          note: t.muted(
            `${count(left)} of ${count(daily.size)} ${daily.name === 'tpd' ? 'tokens' : 'requests'} left today`,
          ),
        });
      else
        rows.push({
          label,
          fraction: null,
          note: t.muted(findRow(m.ledger, h) ? 'limit not learned yet' : 'unused'),
        });
    }
  }
  return rows;
}

export function renderDashboard(t: Theme, m: DashboardModel, w: number): string[] {
  const out: string[] = [];
  const tz = m.config.schedule.timezone;
  const p = progress(m.stories);
  const star = t.unicode ? '✻' : '*';

  // Header, in the shape of Claude Code's welcome panel.
  const running = m.stories.find((s) => s.status === 'in_progress');
  const waking =
    m.state.next_wake && Date.parse(m.state.next_wake) > m.now
      ? Date.parse(m.state.next_wake)
      : null;
  let line: string;
  if (m.state.kill_switch.stopped)
    line = `${glyph(t, 'block')} ${t.bold('Stopped')} ${t.muted(truncate(m.state.kill_switch.reason ?? '', w - 20))}`;
  else if (p.total > 0 && p.pending === 0)
    line = `${glyph(t, 'pass')} ${t.bold('Done')} ${t.muted(`${p.passed} of ${p.total} stories pass`)}`;
  else if (waking && /(?:^|: )blocked\b|depends on parked/.test(m.state.next_wake_reason ?? ''))
    line = `${glyph(t, 'block')} ${t.bold('Blocked: needs you')} ${t.muted(truncate((m.state.next_wake_reason ?? '').replace(/^(?:sleeping until \S+: )?(?:blocked: )?/, ''), w - 26))}`;
  else if (waking)
    line = `${glyph(t, 'wait')} ${t.bold('Waiting for quota')} ${t.muted(`until ${clock(waking, tz)} (${relative(waking, m.now)})`)}`;
  else if (running)
    line = `${spinnerFrame(t, m.frame ?? 0)} ${t.brand(SIMMER_VERBS[m.state.counters.ticks_total % SIMMER_VERBS.length]!)}${t.brand('…')} ${t.bold(running.id)} ${running.title}`;
  else if (m.state.last_tick_at)
    line = `${glyph(t, 'todo')} ${t.bold('Idle')} ${t.muted(`last tick ${relative(Date.parse(m.state.last_tick_at), m.now)}`)}`;
  else line = `${glyph(t, 'todo')} ${t.bold('Not started')} ${t.muted(`run ${BRAND.bin} start`)}`;
  const sub = [m.repo ?? 'local repo', `policy ${m.config.policy}`, tz].join(t.muted(' · '));
  out.push(
    ...box(t, [line, t.muted(sub)], {
      width: w,
      title: `${t.brand(star)} ${t.bold(BRAND.name)}`,
      aside: t.muted(`v${m.version}`),
    }),
  );
  out.push('');

  if (m.stories.length) {
    out.push(`  ${t.muted('tonight')}  ${nightStrip(t, m, Math.max(12, Math.min(48, w - 24)))}`);
    out.push('');
    const pct = p.total ? Math.round((p.passed / p.total) * 100) : 0;
    out.push(rule(t, `Stories ${p.passed}/${p.total}${p.total ? ` · ${pct}%` : ''}`, w));
    const visible = m.stories.filter((s) => s.status !== 'split');
    const idw = Math.max(...visible.map((s) => width(s.id)), 3);
    const titleW = Math.max(16, Math.floor((w - idw - 6) * 0.48));
    // Long plans: show everything not yet passed, and the last few passes.
    const passed = visible.filter((s) => s.status === 'passed');
    const shown =
      visible.length > 16
        ? [...passed.slice(-4), ...visible.filter((s) => s.status !== 'passed')]
        : visible;
    if (shown.length < visible.length)
      out.push(`  ${t.muted(`… ${visible.length - shown.length} earlier stories passed`)}`);
    for (const s of shown.slice(0, 20)) {
      const title = padEnd(truncate(s.title, titleW), titleW);
      const note = truncate(storyNote(t, s), w - idw - titleW - 8);
      const titleColored =
        s.status === 'passed' ? t.muted(title) : s.status === 'in_progress' ? t.bold(title) : title;
      out.push(
        `  ${glyph(t, storyStatus(s))} ${padEnd(t.bold(s.id), idw)}  ${titleColored}  ${note}`,
      );
    }
    if (shown.length > 20) out.push(`  ${t.muted(`… and ${shown.length - 20} more`)}`);
    out.push('');
  }

  const q = quotaRows(t, m);
  out.push(rule(t, 'Quota', w));
  if (!q.length)
    out.push(
      `  ${t.muted('no free provider keys found; add one with gh secret set GROQ_API_KEY')}`,
    );
  const lw = Math.min(34, Math.max(...q.map((r) => width(r.label)), 10));
  for (const r of q)
    out.push(`  ${padEnd(truncate(r.label, lw), lw)}  ${meter(t, r.fraction, 12)}  ${r.note}`);
  if (m.ledger.money.length) {
    const spent = m.ledger.money.filter((x) => x.kind === 'actual').reduce((s, x) => s + x.usd, 0);
    out.push(
      `  ${padEnd('money', lw)}  ${meter(t, m.config.budget.total_usd ? 1 - spent / m.config.budget.total_usd : null, 12)}  ${t.muted(`$${spent.toFixed(2)} of $${m.config.budget.total_usd.toFixed(2)}`)}`,
    );
  }
  out.push('');

  if (m.estimate && m.estimate.storiesLeft > 0) {
    out.push(rule(t, 'Estimate', w));
    const e = m.estimate;
    if (e.p50Finish && e.p80Finish) {
      const nights =
        e.nightsP50 === e.nightsP80
          ? `${e.nightsP50} night${e.nightsP50 === 1 ? '' : 's'}`
          : `${e.nightsP50}–${e.nightsP80} nights`;
      out.push(
        ...kv(t, [
          [
            'finish',
            `${t.bold(nights)}  ${t.muted(`likely ${fmtDay(e.p50Finish, tz)}, ${fmtDay(e.p80Finish, tz)} at worst (P80)`)}`,
          ],
          [
            'confidence',
            e.confidence === 'low'
              ? t.fail(e.confidenceText)
              : e.confidence === 'medium'
                ? t.info(e.confidenceText)
                : t.pass(e.confidenceText),
          ],
          ...(e.parkRate > 0.05
            ? [
                [
                  'parked',
                  t.muted(`about ${Math.round(e.parkRate * 100)}% of what is left may need you`),
                ] as [string, string],
              ]
            : []),
          ...(e.usd
            ? [
                [
                  'cost',
                  `$${e.usd.low.toFixed(2)}–$${e.usd.high.toFixed(2)} ${t.muted(`(cap $${e.usd.cap})`)}`,
                ] as [string, string],
              ]
            : []),
        ]).map((l) => `  ${l}`),
      );
    } else out.push(`  ${t.fail(e.confidenceText)}`);
    out.push('');
  }

  const notes = latestNotes(m.state.notes.filter((n) => n.level !== 'info')).slice(-4);
  if (notes.length) {
    out.push(rule(t, 'Needs you', w));
    for (const n of notes)
      out.push(`  ${n.level === 'action' ? t.block('!') : t.fail('-')} ${truncate(n.text, w - 6)}`);
    out.push('');
  }
  if (m.state.pr_url) out.push(`  ${t.muted('pull request')}  ${t.info(m.state.pr_url)}`, '');

  if (m.interactive)
    out.push(
      `  ${hints(t, [
        ['q', 'quit'],
        ['r', 'refresh'],
        ['l', 'log'],
        ['s', 'stop'],
      ])}`,
    );
  // A dashboard line must never wrap: wrapping breaks live redraws and column alignment.
  return out.map((l) => truncate(l, w));
}

/**
 * One line per thing that needs you: the same text once, and only the newest note about a story,
 * so a story retried and parked again is not listed twice.
 */
export function latestNotes<N extends { text: string }>(notes: N[]): N[] {
  const seen = new Set<string>();
  const out: N[] = [];
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i]!;
    const key = /^(S\d+[a-z]?)\b/.exec(n.text)?.[1] ?? n.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(n);
  }
  return out;
}

function count(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  return n.toLocaleString('en-US');
}

function fmtDay(at: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

export { duration };
