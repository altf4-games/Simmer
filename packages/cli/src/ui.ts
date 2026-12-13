/**
 * Line-level output helpers for one-shot commands. Colours and glyphs come from the theme in
 * tui/term.ts (truecolor, 256 or 16 colours; NO_COLOR and non-TTY give plain text).
 */
import { glyph } from './tui/components.ts';
import { theme } from './tui/term.ts';

const t = () => theme();

export const c = {
  bold: (s: string) => t().bold(s),
  dim: (s: string) => t().muted(s),
  red: (s: string) => t().block(s),
  green: (s: string) => t().pass(s),
  yellow: (s: string) => t().fail(s),
  cyan: (s: string) => t().info(s),
  brand: (s: string) => t().brand(s),
};

export function heading(s: string): void {
  const th = t();
  console.log(`\n${th.brand(th.unicode ? '✻' : '*')} ${th.bold(s)}`);
}

export function ok(s: string): void {
  console.log(`  ${glyph(t(), 'pass')} ${s}`);
}

export function warn(s: string): void {
  console.log(`  ${t().fail(t().unicode ? '▲' : '!')} ${s}`);
}

export function fail(s: string): void {
  console.log(`  ${glyph(t(), 'fail')} ${s}`);
}

export function info(s: string): void {
  console.log(`    ${s}`);
}

/** A command the user can copy, shown dim with a prompt mark. */
export function hint(cmd: string): void {
  console.log(`    ${t().muted('$')} ${t().info(cmd)}`);
}

export class CliError extends Error {
  readonly exitCode: number;
  readonly hint?: string;
  constructor(message: string, exitCode = 1, hintText?: string) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
    if (hintText) this.hint = hintText;
  }
}
