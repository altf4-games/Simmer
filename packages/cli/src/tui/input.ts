/**
 * A single-line editor for the app's input box: pure state in, state out, so every key is
 * unit-testable. Keys follow readline's keypress names; the usual shell bindings work
 * (Ctrl-A/E/U/K/W, Home/End, arrows, Alt-arrows by word).
 */
export interface LineState {
  value: string;
  cursor: number;
}

export interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

export const EMPTY: LineState = { value: '', cursor: 0 };

const chars = (s: string) => Array.from(s);

function wordLeft(v: string[], at: number): number {
  let i = at;
  while (i > 0 && v[i - 1] === ' ') i--;
  while (i > 0 && v[i - 1] !== ' ') i--;
  return i;
}

function wordRight(v: string[], at: number): number {
  let i = at;
  while (i < v.length && v[i] === ' ') i++;
  while (i < v.length && v[i] !== ' ') i++;
  return i;
}

/** Apply one keypress. Returns null when the key is not an editing key (the app handles it). */
export function edit(st: LineState, str: string | undefined, key: Key): LineState | null {
  const v = chars(st.value);
  const at = Math.min(st.cursor, v.length);
  const set = (arr: string[], cursor: number): LineState => ({ value: arr.join(''), cursor });
  const name = key.name;
  if (key.ctrl) {
    switch (name) {
      case 'a':
        return { ...st, cursor: 0 };
      case 'e':
        return { ...st, cursor: v.length };
      case 'u':
        return set(v.slice(at), 0);
      case 'k':
        return set(v.slice(0, at), at);
      case 'w': {
        const from = wordLeft(v, at);
        return set([...v.slice(0, from), ...v.slice(at)], from);
      }
      case 'left':
        return { ...st, cursor: wordLeft(v, at) };
      case 'right':
        return { ...st, cursor: wordRight(v, at) };
      default:
        return null;
    }
  }
  if (key.meta) {
    if (name === 'left' || name === 'b') return { ...st, cursor: wordLeft(v, at) };
    if (name === 'right' || name === 'f') return { ...st, cursor: wordRight(v, at) };
    if (name === 'backspace') {
      const from = wordLeft(v, at);
      return set([...v.slice(0, from), ...v.slice(at)], from);
    }
    return null;
  }
  switch (name) {
    case 'left':
      return { ...st, cursor: Math.max(0, at - 1) };
    case 'right':
      return { ...st, cursor: Math.min(v.length, at + 1) };
    case 'home':
      return { ...st, cursor: 0 };
    case 'end':
      return { ...st, cursor: v.length };
    case 'backspace':
      return at === 0 ? st : set([...v.slice(0, at - 1), ...v.slice(at)], at - 1);
    case 'delete':
      return at >= v.length ? st : set([...v.slice(0, at), ...v.slice(at + 1)], at);
    default:
      break;
  }
  // Printable text, including a pasted run of characters. Newlines and other control
  // characters are dropped: the box is one line.
  if (str && !['return', 'enter', 'tab', 'escape', 'up', 'down'].includes(name ?? '')) {
    // eslint-disable-next-line no-control-regex
    const text = chars(str.replace(/[\u0000-\u001f\u007f]/g, ''));
    if (!text.length) return null;
    return set([...v.slice(0, at), ...text, ...v.slice(at)], at + text.length);
  }
  return null;
}

/** Up/down through earlier entries, keeping what was being typed as the newest entry. */
export class History {
  private readonly items: string[] = [];
  private pos = 0;
  private draft = '';

  push(line: string): void {
    if (line && this.items[this.items.length - 1] !== line) this.items.push(line);
    if (this.items.length > 200) this.items.shift();
    this.pos = this.items.length;
    this.draft = '';
  }

  up(current: string): string | null {
    if (this.pos === 0) return null;
    if (this.pos === this.items.length) this.draft = current;
    this.pos--;
    return this.items[this.pos] ?? null;
  }

  down(): string | null {
    if (this.pos >= this.items.length) return null;
    this.pos++;
    return this.pos === this.items.length ? this.draft : (this.items[this.pos] ?? null);
  }
}
