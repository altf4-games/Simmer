import { BRAND } from './brand.ts';
import type { Ledger } from './ledger/schema.ts';
import { spend } from './ledger/money.ts';
import { nightOf } from './time.ts';
import type { State } from './state.ts';
import { blockedByParked, progress, type Story } from './stories.ts';

export interface ReportInput {
  stories: Story[];
  ledger: Ledger;
  state: State;
  night: string;
  now: string;
  /** Formatted current estimate line (from formatEstimate). */
  etaLine: string;
  prUrl?: string | null;
  timezone: string;
}

function fmt(iso: string | null, tz: string): string {
  if (!iso) return 'unknown';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * The morning report. Honest first: what is not finished, and why, comes before what passed.
 */
export function renderReport(r: ReportInput): string {
  const p = progress(r.stories);
  const leaves = r.stories.filter((s) => s.status !== 'split');
  const parked = leaves.filter((s) => s.status === 'parked');
  const passed = leaves.filter((s) => s.status === 'passed');
  const pending = leaves.filter((s) => s.status === 'pending' || s.status === 'in_progress');
  const tonight = r.stories.flatMap((s) =>
    s.attempts
      .filter((a) => a.at !== undefined && nightOf(Date.parse(a.at), r.timezone) === r.night)
      .map((a) => ({ s, a })),
  );
  const money = spend(r.ledger, r.night, null);
  const removed = r.ledger.rows.filter((x) => x.status !== 'ok');
  const out: string[] = [];

  out.push(`# ${BRAND.name} report`, '');
  out.push(
    `_Updated ${fmt(r.now, r.timezone)}${r.prUrl ? ` · [pull request](${r.prUrl})` : ''}_`,
    '',
  );
  const headline = [
    `**${p.passed} of ${p.total} stories pass their acceptance tests.**`,
    p.parked ? `${p.parked} parked for you.` : 'None parked.',
    p.pending ? `${p.pending} still to do.` : '',
  ];
  out.push(headline.filter(Boolean).join(' '), '');
  out.push(`**Estimate:** ${r.etaLine}`, '');

  out.push('## Not finished', '');
  if (parked.length === 0 && pending.length === 0) out.push('Everything in scope is finished.');
  for (const s of parked) {
    const models = [...new Set(s.attempts.map((a) => a.model))].join(', ') || 'no model';
    out.push(
      `- **${s.id} ${s.title}**: parked. ${s.park_reason ?? 'No reason recorded'}. Tried ${plural(s.attempts.length, 'time')} with ${models}.`,
    );
  }
  for (const s of pending) {
    const blocker = blockedByParked(r.stories, s);
    out.push(
      `- ${s.id} ${s.title}: ${blocker ? `waiting on parked ${blocker}` : 'not started yet'}.`,
    );
  }
  out.push('');

  out.push('## Finished', '');
  if (passed.length === 0) out.push('Nothing yet.');
  for (const s of passed) {
    const win = s.attempts.find((a) => a.result === 'pass');
    const parts = [plural(s.attempts.length, 'attempt')];
    if (win) parts.push(win.model);
    if (win?.commit) parts.push(win.commit.slice(0, 7));
    out.push(`- ${s.id} ${s.title} (${parts.join(', ')})`);
  }
  out.push('');

  out.push('## Tonight', '');
  const passes = tonight.filter((t) => t.a.result === 'pass').length;
  const tokens = tonight.reduce((n, t) => n + t.a.tokens_in + t.a.tokens_out, 0);
  out.push(
    `${plural(tonight.length, 'attempt')}, ${passes} passed, ${tokens.toLocaleString('en-US')} tokens.`,
  );
  if (money.total > 0) {
    out.push('', '| Provider | Spend (all time) |', '| --- | --- |');
    for (const [prov, usd] of Object.entries(money.byProvider))
      out.push(`| ${prov} | $${usd.toFixed(2)} |`);
    out.push('', `Tonight: $${money.night.toFixed(2)}. All time: $${money.total.toFixed(2)}.`);
  } else {
    out.push('No money was spent.');
  }
  out.push('');

  if (removed.length) {
    out.push('## Provider changes', '');
    for (const x of removed) {
      const what =
        x.status === 'removed_suspected' ? 'probably removed from the free tier' : 'degraded';
      const last = x.removal_hits.at(-1);
      const lastText = last
        ? last.http === 0
          ? 'missing from the model list'
          : `last HTTP ${last.http}`
        : 'no detail';
      out.push(
        `- ${x.provider}/${x.model} is **${what}** (${plural(x.removal_hits.length, 'hit')}, ${lastText}). ${x.status === 'removed_suspected' ? 'It is no longer routed.' : 'It is tried once more on another day.'}`,
      );
    }
    out.push('');
  }

  const hist = r.state.eta_history;
  if (hist.length >= 2) {
    out.push(
      '## Estimate history',
      '',
      '| When | Stories left | P50 | P80 | Confidence |',
      '| --- | --- | --- | --- | --- |',
    );
    const rows = [hist[0]!, ...hist.slice(-5)].filter((h, i, a) => a.indexOf(h) === i);
    for (const h of rows) {
      out.push(
        `| ${fmt(h.at, r.timezone)} | ${h.stories_left} | ${fmt(h.p50_finish, r.timezone)} | ${fmt(h.p80_finish, r.timezone)} | ${h.confidence} |`,
      );
    }
    out.push('');
  }

  const actions = r.state.notes.filter((n) => n.level === 'action');
  if (actions.length) {
    out.push('## Needs you', '');
    for (const n of actions.slice(-10)) out.push(`- ${n.text}`);
    out.push('');
  }

  const providers = [
    ...new Set(r.stories.flatMap((s) => s.attempts.map((a) => a.model.split('/')[0]))),
  ];
  out.push('## AI-assistance disclosure', '');
  out.push(
    `The code on the \`${BRAND.workBranch}\` branch was generated by language models (${providers.join(', ') || 'none yet'}) driven by ${BRAND.name}, and checked against acceptance tests that were written before the code. A person should review it before relying on it. If you use this work for a course or competition, follow its rules on AI assistance and include this section.`,
  );
  return out.join('\n') + '\n';
}

/** progress.md carries lessons between fresh-context iterations. Keep it short. */
export function appendLesson(progressMd: string, line: string, maxLines = 60): string {
  const lines = progressMd.split('\n').filter((l) => l.startsWith('- '));
  lines.push(`- ${line.replace(/\s+/g, ' ').slice(0, 240)}`);
  return `# Progress notes\n\nLessons carried between iterations. Newest last.\n\n${lines.slice(-maxLines).join('\n')}\n`;
}
