/**
 * Full-window drawing for the app, on the terminal's alternate screen (as Claude Code, vim and
 * less use): the app owns every row, the terminal's own scrollback is untouched, and leaving
 * restores the screen exactly as it was. Frames are diffed row by row so only changed rows are
 * rewritten, which keeps a 10 fps spinner free of flicker.
 */

export const ENTER =
  '\x1b[?1049h' + // alternate screen
  '\x1b[?25l' + // hide the cursor (the input box draws its own)
  '\x1b[?1000h\x1b[?1006h' + // mouse wheel reports, SGR encoding
  '\x1b[?2004h' + // bracketed paste
  '\x1b[2J\x1b[H';

export const LEAVE = '\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l';

/** The escape sequence that turns the previous frame into the next one. */
export function diffFrame(prev: string[], next: string[], rows: number): string {
  let buf = '';
  for (let i = 0; i < rows; i++) {
    const line = next[i] ?? '';
    if (line === (prev[i] ?? '') && i < prev.length) continue;
    buf += `\x1b[${i + 1};1H\x1b[2K${line}`;
  }
  return buf;
}

/**
 * The rows to show: the transcript, scrolled `scroll` lines up from its end, followed by the
 * bottom area. A short transcript sits at the top with the input right under it; a long one fills
 * the window and the bottom area is pinned to the last rows.
 */
export function layout(
  transcript: string[],
  bottom: string[],
  rows: number,
  scroll: number,
): { frame: string[]; scroll: number; above: number; below: number } {
  const room = Math.max(1, rows - bottom.length);
  const maxScroll = Math.max(0, transcript.length - room);
  const s = Math.min(Math.max(0, scroll), maxScroll);
  const end = transcript.length - s;
  const start = Math.max(0, end - room);
  return {
    frame: [...transcript.slice(start, end), ...bottom].slice(0, rows),
    scroll: s,
    above: start,
    below: s,
  };
}

/** A mouse report from the terminal (SGR mode); only the wheel is used. */
export function parseMouse(data: string): { rest: string; wheel: number } {
  let wheel = 0;
  // eslint-disable-next-line no-control-regex
  const rest = data.replace(/\x1b\[<(\d+);\d+;\d+[mM]/g, (_, b: string) => {
    const code = Number(b);
    if (code === 64) wheel -= 1;
    else if (code === 65) wheel += 1;
    return '';
  });
  return { rest, wheel };
}
