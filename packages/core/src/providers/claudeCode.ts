import { localParts, zonedTimeToInstant, DAY, isValidTimeZone } from '../time.ts';
import type { LimitEvent } from './types.ts';

/**
 * Claude Code CLI adapter, pure parts. Flags verified from `claude --help` on 2.1.346
 * (docs/verified-facts.md). Simmer only spawns the user's installed binary; it never reads,
 * copies or passes a credential. Generation runs with editing tools only: no shell, no web,
 * no MCP servers.
 */
export const CLAUDE_GENERATE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'] as const;
export const CLAUDE_DENIED_TOOLS = [
  'Bash',
  'WebFetch',
  'WebSearch',
  'Task',
  'NotebookEdit',
] as const;

export function claudeArgs(opts: { prompt: string; model?: string }): string[] {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--restricted',
    '--tools',
    CLAUDE_GENERATE_TOOLS.join(','),
    '--disallowed-tools',
    CLAUDE_DENIED_TOOLS.join(','),
    '--permission-mode',
    'acceptEdits',
    '--permission-prompts',
    'none',
    '--strict-mcp-config',
    '--no-session-persistence',
  ];
  if (opts.model && opts.model !== 'default') args.push('--model', opts.model);
  args.push(opts.prompt);
  return args;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * Recognise a Claude subscription limit message and its reset time.
 *
 * Wording and time zone are UNVERIFIED (CLAUDE.md §5b): known shapes from secondary sources:
 *   "You've hit your session limit · resets 3:45pm"
 *   "You've hit your weekly limit · resets Mon 12:00am"
 *   "5-hour limit reached ∙ resets 3am"
 *   "Claude usage limit reached. Your limit will reset at 3pm (Asia/Kolkata)."
 *   "Claude AI usage limit reached|1797190000"            (older epoch form)
 * Times without an explicit zone are read in `tz` (the user's configured zone). A time without a
 * date means its next occurrence. Anything unparseable returns resetAt null: the caller probes.
 */
export function parseClaudeLimit(text: string, now: number, tz: string): LimitEvent | null {
  const t = text.replace(/[’]/g, "'");
  const isLimit =
    /hit your (?:session|weekly|usage|5-hour|opus|sonnet)?\s*limit/i.test(t) ||
    /usage limit reached/i.test(t) ||
    /(?:5-hour|session|weekly) limit reached/i.test(t) ||
    /out of (?:extra )?usage/i.test(t);
  if (!isLimit) return null;
  const scope: LimitEvent['scope'] = /weekly|week/i.test(t)
    ? 'weekly'
    : /session|5-hour|5 hour/i.test(t)
      ? 'session'
      : 'unknown';
  const excerpt = t.slice(0, 300);

  const epoch = /limit reached\|(\d{10})\b/.exec(t);
  if (epoch) return { scope, resetAt: Number(epoch[1]) * 1000, text: excerpt };

  const zoneMatch = /\(([A-Za-z_]+\/[A-Za-z_/]+|UTC)\)/.exec(t);
  const zone = zoneMatch && isValidTimeZone(zoneMatch[1]!) ? zoneMatch[1]! : tz;

  const m =
    /resets?(?: at| on)?\s+(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(
      t,
    );
  if (!m) return { scope, resetAt: null, text: excerpt };
  let hour = Number(m[4]);
  const minute = m[5] ? Number(m[5]) : 0;
  const ampm = m[6]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return { scope, resetAt: null, text: excerpt };

  const p = localParts(now, zone);
  let resetAt: number;
  if (m[2] && m[3]) {
    const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    let year = p.year;
    resetAt = zonedTimeToInstant(zone, year, month, Number(m[3]), hour, minute);
    if (resetAt < now - DAY)
      resetAt = zonedTimeToInstant(zone, ++year, month, Number(m[3]), hour, minute);
  } else if (m[1]) {
    const want = WEEKDAYS.indexOf(m[1].toLowerCase());
    let delta = (want - p.weekday + 7) % 7;
    resetAt = zonedTimeToInstant(zone, p.year, p.month, p.day + delta, hour, minute);
    if (resetAt <= now) {
      delta += 7;
      resetAt = zonedTimeToInstant(zone, p.year, p.month, p.day + delta, hour, minute);
    }
  } else {
    resetAt = zonedTimeToInstant(zone, p.year, p.month, p.day, hour, minute);
    if (resetAt <= now)
      resetAt = zonedTimeToInstant(zone, p.year, p.month, p.day + 1, hour, minute);
  }
  return { scope, resetAt, text: excerpt };
}

/** When to probe again after an unparseable limit: 15 to 30 minutes with jitter, never tighter. */
export function nextProbeAt(now: number, rng: () => number): number {
  return now + 15 * 60_000 + Math.floor(rng() * 15 * 60_000);
}

/** Parse `claude -p --output-format json` output defensively: its schema is not documented. */
export function parseClaudeJson(stdout: string): {
  result: string | null;
  isError: boolean;
  raw: Record<string, unknown> | null;
} {
  const line = stdout
    .trim()
    .split('\n')
    .reverse()
    .find((l) => l.trim().startsWith('{'));
  if (!line) return { result: null, isError: false, raw: null };
  try {
    const raw = JSON.parse(line) as Record<string, unknown>;
    return {
      result: typeof raw.result === 'string' ? raw.result : null,
      isError: raw.is_error === true || raw.subtype === 'error',
      raw,
    };
  } catch {
    return { result: null, isError: false, raw: null };
  }
}

/** Compare dotted versions. */
export function versionAtLeast(have: string, min: string): boolean {
  const a = have.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
