/**
 * Terminal basics with no dependencies: colour depth detection, a palette, display width, and
 * small layout helpers. Everything here is pure (inputs in, strings out) so it can be tested at a
 * fixed width and colour level.
 *
 * The palette is the landing page's night: sodium-orange ink for the brand, green for passing,
 * amber for failing, coral for blocked, violet for parked, blue for waiting. Same meaning in both.
 */

export type ColorLevel = 0 | 1 | 2 | 3; // none | 16 | 256 | truecolor

export function detectColorLevel(
  env: NodeJS.ProcessEnv = process.env,
  isTTY = process.stdout.isTTY === true,
): ColorLevel {
  if ('NO_COLOR' in env && env.NO_COLOR !== '') return 0;
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    if (force === '0' || force === 'false') return 0;
    if (force === '1' || force === '' || force === 'true') return 1;
    if (force === '2') return 2;
    if (force === '3') return 3;
  }
  if (!isTTY || env.TERM === 'dumb') return 0;
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return 3;
  if (
    /^(xterm-kitty|wezterm|alacritty|ghostty)/.test(env.TERM ?? '') ||
    env.TERM_PROGRAM === 'iTerm.app' ||
    env.TERM_PROGRAM === 'vscode' ||
    env.WT_SESSION
  )
    return 3;
  if (/256/.test(env.TERM ?? '')) return 2;
  return 1;
}

type Rgb = [number, number, number];

const hex = (h: string): Rgb => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

/** Nearest xterm-256 colour (6x6x6 cube or grey ramp). */
function to256([r, g, b]: Rgb): number {
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const q = (v: number) => Math.round((v / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

export interface Paint {
  level: ColorLevel;
  fg(color: string, s: string): string;
  bold(s: string): string;
  dim(s: string): string;
  italic(s: string): string;
  inverse(s: string): string;
}

export function makePaint(level: ColorLevel, fallback16: Record<string, number> = {}): Paint {
  const sgr = (open: string, close: string) => (s: string) =>
    level === 0 || s === '' ? s : `\x1b[${open}m${s}\x1b[${close}m`;
  return {
    level,
    fg(color, s) {
      if (level === 0 || s === '') return s;
      const rgb = hex(color);
      if (level === 3) return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m${s}\x1b[39m`;
      if (level === 2) return `\x1b[38;5;${to256(rgb)}m${s}\x1b[39m`;
      return `\x1b[${fallback16[color] ?? 37}m${s}\x1b[39m`;
    },
    bold: sgr('1', '22'),
    dim: sgr('2', '22'),
    italic: sgr('3', '23'),
    inverse: sgr('7', '27'),
  };
}

export const PALETTE = {
  brand: '#e8a46a', // sodium street light
  ink: '#f3e6d6',
  muted: '#9a8f9e',
  pass: '#7fd49b',
  fail: '#f0a35e',
  block: '#ff7a6b',
  park: '#d6b6ff',
  wait: '#8fb4ff',
  info: '#a9c3e8',
} as const;

const FALLBACK_16: Record<string, number> = {
  [PALETTE.brand]: 33,
  [PALETTE.ink]: 37,
  [PALETTE.muted]: 90,
  [PALETTE.pass]: 32,
  [PALETTE.fail]: 33,
  [PALETTE.block]: 31,
  [PALETTE.park]: 35,
  [PALETTE.wait]: 34,
  [PALETTE.info]: 36,
};

export interface Theme extends Paint {
  brand(s: string): string;
  ink(s: string): string;
  muted(s: string): string;
  pass(s: string): string;
  fail(s: string): string;
  block(s: string): string;
  park(s: string): string;
  wait(s: string): string;
  info(s: string): string;
  /** Use Unicode glyphs (false on terminals that cannot show them). */
  unicode: boolean;
}

export function makeTheme(level: ColorLevel, unicode = true): Theme {
  const p = makePaint(level, FALLBACK_16);
  const f = (c: string) => (s: string) => p.fg(c, s);
  return {
    ...p,
    brand: f(PALETTE.brand),
    ink: f(PALETTE.ink),
    muted: f(PALETTE.muted),
    pass: f(PALETTE.pass),
    fail: f(PALETTE.fail),
    block: f(PALETTE.block),
    park: f(PALETTE.park),
    wait: f(PALETTE.wait),
    info: f(PALETTE.info),
    unicode,
  };
}

export function supportsUnicode(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): boolean {
  if (env.SIMMER_ASCII === '1') return false;
  if (platform !== 'win32') return env.TERM !== 'linux';
  return Boolean(env.WT_SESSION || env.TERM_PROGRAM === 'vscode' || env.ConEmuTask);
}

let current: Theme | null = null;
/** The process-wide theme, from the environment. Tests build their own with makeTheme. */
export function theme(): Theme {
  current ??= makeTheme(detectColorLevel(), supportsUnicode());
  return current;
}
export function setTheme(t: Theme | null): void {
  current = t;
}

// ---- width ----------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export const stripAnsi = (s: string): string => s.replace(ANSI, '');

/** Code points that take two columns: CJK, Hangul, fullwidth forms, most emoji. */
function wide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Zero-width: combining marks, variation selectors, joiners, Indic vowel signs and viramas. */
function zero(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x0900 && cp <= 0x0903) ||
    (cp >= 0x093a && cp <= 0x094f && cp !== 0x093d) ||
    (cp >= 0x0951 && cp <= 0x0957) ||
    (cp >= 0x0962 && cp <= 0x0963) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff)
  );
}

export function width(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    if (zero(cp)) continue;
    w += wide(cp) ? 2 : 1;
  }
  return w;
}

/** Cut to at most `max` columns, keeping ANSI codes intact and adding an ellipsis when cut. */
export function truncate(s: string, max: number, ellipsis = '…'): string {
  if (width(s) <= max) return s;
  if (max <= 0) return '';
  const room = max - width(ellipsis);
  let out = '';
  let w = 0;
  let i = 0;
  let cut = false;
  while (i < s.length) {
    ANSI.lastIndex = i;
    const m = ANSI.exec(s);
    if (m && m.index === i) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    const cw = width(ch);
    if (!cut && w + cw > room) cut = true;
    if (!cut) {
      out += ch;
      w += cw;
    }
    i += ch.length;
  }
  return `${out}${ellipsis}${s.includes('\x1b[') ? '\x1b[0m' : ''}`;
}

export function padEnd(s: string, n: number): string {
  return s + ' '.repeat(Math.max(0, n - width(s)));
}

export function padStart(s: string, n: number): string {
  return ' '.repeat(Math.max(0, n - width(s))) + s;
}

/** Word-wrap plain or coloured text to `max` columns. */
export function wrap(s: string, max: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/ +/)) {
      if (line === '') line = word;
      else if (width(line) + 1 + width(word) <= max) line += ` ${word}`;
      else {
        out.push(line);
        line = word;
      }
      while (width(line) > max) {
        out.push(truncate(line, max, ''));
        line = stripAnsi(line).slice(stripAnsi(truncate(line, max, '')).length);
      }
    }
    out.push(line);
  }
  return out;
}

export function termWidth(stream: NodeJS.WriteStream = process.stdout): number {
  const env = Number(process.env.COLUMNS);
  return Math.max(
    40,
    Math.min(stream.columns || (Number.isFinite(env) && env > 0 ? env : 80), 120),
  );
}
