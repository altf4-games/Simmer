import { padEnd, type Theme, truncate, width } from './term.ts';

/** Story and event states, one glyph and one colour each, the same everywhere in the CLI. */
export type Status =
  'pass' | 'fail' | 'block' | 'park' | 'wait' | 'run' | 'todo' | 'split' | 'info';

const GLYPH: Record<Status, [string, string]> = {
  pass: ['✓', '+'],
  fail: ['✗', 'x'],
  block: ['⊘', '!'],
  park: ['◇', '~'],
  wait: ['◔', 'z'],
  run: ['●', '*'],
  todo: ['○', 'o'],
  split: ['⑂', 'Y'],
  info: ['·', '-'],
};

export function glyph(t: Theme, s: Status): string {
  const g = GLYPH[s][t.unicode ? 0 : 1];
  switch (s) {
    case 'pass':
      return t.pass(g);
    case 'fail':
      return t.fail(g);
    case 'block':
      return t.block(g);
    case 'park':
      return t.park(g);
    case 'wait':
      return t.wait(g);
    case 'run':
      return t.brand(g);
    default:
      return t.muted(g);
  }
}

export interface BoxOptions {
  width: number;
  title?: string;
  /** Right-aligned text in the top border. */
  aside?: string;
  color?: (s: string) => string;
  padding?: number;
}

/** Rounded box, as in Claude Code's welcome panel. Lines longer than the box are truncated. */
export function box(t: Theme, lines: string[], o: BoxOptions): string[] {
  const color = o.color ?? t.muted;
  const pad = o.padding ?? 1;
  const inner = o.width - 2;
  const [tl, tr, bl, br, h, v] = t.unicode
    ? ['╭', '╮', '╰', '╯', '─', '│']
    : ['+', '+', '+', '+', '-', '|'];
  let top = h.repeat(inner);
  if (o.title || o.aside) {
    const title = o.title ? ` ${o.title} ` : '';
    const aside = o.aside ? ` ${o.aside} ` : '';
    const fill = Math.max(0, inner - width(title) - width(aside) - 1);
    top = `${color(h)}${title}${color(h.repeat(fill))}${aside}`;
    return [
      `${color(tl)}${top}${color(tr)}`,
      ...lines.map(
        (l) =>
          `${color(v)}${' '.repeat(pad)}${padEnd(truncate(l, inner - pad * 2), inner - pad * 2)}${' '.repeat(pad)}${color(v)}`,
      ),
      `${color(bl)}${color(h.repeat(inner))}${color(br)}`,
    ];
  }
  return [
    color(`${tl}${top}${tr}`),
    ...lines.map(
      (l) =>
        `${color(v)}${' '.repeat(pad)}${padEnd(truncate(l, inner - pad * 2), inner - pad * 2)}${' '.repeat(pad)}${color(v)}`,
    ),
    color(`${bl}${h.repeat(inner)}${br}`),
  ];
}

/** A labelled horizontal rule: "── Quota ─────────". */
export function rule(t: Theme, label: string, w: number): string {
  const h = t.unicode ? '─' : '-';
  const head = `${h}${h} `;
  return `${t.muted(head)}${t.bold(label)} ${t.muted(h.repeat(Math.max(0, w - width(head) - width(label) - 1)))}`;
}

/**
 * A meter of `cells` columns using eighth-blocks for smooth fill, coloured by how much is left:
 * green with plenty, amber under 30%, coral under 10%.
 */
export function meter(t: Theme, fraction: number | null, cells: number): string {
  if (fraction === null) return t.muted((t.unicode ? '┄' : '.').repeat(cells));
  const f = Math.max(0, Math.min(1, fraction));
  const color = f < 0.1 ? t.block : f < 0.3 ? t.fail : t.pass;
  if (!t.unicode) {
    const n = Math.round(f * cells);
    return color('#'.repeat(n)) + t.muted('.'.repeat(cells - n));
  }
  const eighths = Math.round(f * cells * 8);
  const full = Math.floor(eighths / 8);
  const part = eighths % 8;
  const partial = part ? ' ▏▎▍▌▋▊▉'[part]! : '';
  const rest = cells - full - (part ? 1 : 0);
  return color('█'.repeat(full) + partial) + t.muted('░'.repeat(Math.max(0, rest)));
}

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const SPINNER_ASCII = ['-', '\\', '|', '/'];

/** What a tick is doing, phrased like a kitchen rather than a machine. Picked by tick number. */
export const SIMMER_VERBS = [
  'Simmering',
  'Stirring',
  'Reducing',
  'Tasting',
  'Seasoning',
  'Skimming',
  'Steeping',
  'Folding in',
];

export function spinnerFrame(t: Theme, n: number): string {
  const frames = t.unicode ? SPINNER_FRAMES : SPINNER_ASCII;
  return t.brand(frames[n % frames.length]!);
}

/** "3h 12m", "45s", "2d 4h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** "in 3h 12m" / "5m ago" / "now". */
export function relative(at: number, now: number): string {
  const d = at - now;
  if (Math.abs(d) < 30_000) return 'now';
  return d > 0 ? `in ${duration(d)}` : `${duration(-d)} ago`;
}

export function clock(at: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** Two columns: dim labels, values. */
export function kv(t: Theme, rows: [string, string][], labelWidth?: number): string[] {
  const lw = labelWidth ?? Math.max(...rows.map(([k]) => width(k)));
  return rows.map(([k, v]) => `${t.muted(padEnd(k, lw))}  ${v}`);
}

/** Footer of key hints: "q quit · r refresh". */
export function hints(t: Theme, keys: [string, string][]): string {
  return keys.map(([k, what]) => `${t.bold(k)} ${t.muted(what)}`).join(t.muted('  ·  '));
}
