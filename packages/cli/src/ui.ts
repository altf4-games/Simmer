/** Small terminal helpers. No colour library: plain ANSI only when stdout is a TTY. */

const tty = process.stdout.isTTY === true && !process.env.NO_COLOR;
const wrap = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);

export const c = {
  bold: wrap('1'),
  dim: wrap('2'),
  red: wrap('31'),
  green: wrap('32'),
  yellow: wrap('33'),
  cyan: wrap('36'),
};

export function heading(s: string): void {
  console.log(`\n${c.bold(s)}`);
}

export function ok(s: string): void {
  console.log(`${c.green('ok')}    ${s}`);
}

export function warn(s: string): void {
  console.log(`${c.yellow('warn')}  ${s}`);
}

export function fail(s: string): void {
  console.log(`${c.red('fail')}  ${s}`);
}

export function info(s: string): void {
  console.log(`      ${s}`);
}

export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}
