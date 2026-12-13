import { truncate } from './term.ts';

/**
 * A redrawable region at the bottom of the terminal, like log-update: each frame replaces the
 * previous one. Lines are truncated to the terminal width so a wrapped line never breaks the
 * cursor arithmetic, and only changed lines are rewritten, which avoids flicker. Output above the
 * region (printed with `log`) scrolls normally.
 */
export class LiveRegion {
  private prev: string[] = [];
  private readonly out: NodeJS.WriteStream;
  private hidden = false;

  constructor(out: NodeJS.WriteStream = process.stdout) {
    this.out = out;
  }

  get interactive(): boolean {
    return this.out.isTTY === true;
  }

  render(lines: string[]): void {
    const cols = this.out.columns || 80;
    const next = lines.map((l) => truncate(l, cols - 1));
    if (!this.interactive) return;
    if (!this.hidden) {
      this.out.write('\x1b[?25l');
      this.hidden = true;
    }
    let buf = '';
    if (this.prev.length) buf += `\x1b[${this.prev.length}A\r`;
    const n = Math.max(next.length, this.prev.length);
    for (let i = 0; i < n; i++) {
      const line = next[i];
      if (line === undefined) buf += '\x1b[2K\n';
      else if (line === this.prev[i])
        buf += '\n'; // unchanged: just move down
      else buf += `\x1b[2K${line}\n`;
    }
    // Move back up over any lines left blank by a shorter frame.
    const extra = n - next.length;
    if (extra > 0) buf += `\x1b[${extra}A`;
    this.out.write(buf);
    this.prev = next;
  }

  /** Print a line above the region (it stays in scrollback). */
  log(line: string): void {
    if (!this.interactive) {
      this.out.write(`${line}\n`);
      return;
    }
    const keep = this.prev;
    this.clear();
    this.out.write(`${line}\n`);
    this.render(keep);
  }

  clear(): void {
    if (!this.interactive || !this.prev.length) return;
    this.out.write(`\x1b[${this.prev.length}A\r\x1b[J`);
    this.prev = [];
  }

  /** Leave the last frame on screen and restore the cursor. */
  done(): void {
    if (this.hidden) this.out.write('\x1b[?25h');
    this.hidden = false;
    this.prev = [];
  }
}

/** Restore the cursor even on Ctrl-C. */
export function restoreCursorOnExit(out: NodeJS.WriteStream = process.stdout): void {
  const restore = () => {
    if (out.isTTY) out.write('\x1b[?25h');
  };
  process.once('exit', restore);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      restore();
      process.exit(130);
    });
  }
}
