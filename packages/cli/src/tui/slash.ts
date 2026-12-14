/**
 * The app's slash commands. Each maps to the same CLI command a script would run, so the app and
 * the CLI can never disagree. `writes` marks commands that change state: those wait while a build
 * is running, so two writers never race on the state branch.
 */
export interface Slash {
  name: string;
  args?: string;
  about: string;
  /** CLI arguments for this command, given what was typed after it. */
  argv?: (rest: string) => string[] | string;
  writes?: boolean;
}

export const SLASH: Slash[] = [
  { name: 'run', about: 'build here: one story at a time, waiting out rate limits', writes: true },
  { name: 'stop', about: 'stop the build after this step (Esc does the same)' },
  {
    name: 'plan',
    args: '[idea]',
    about: 'turn an idea (or RECIPE.md) into stories and frozen tests',
    argv: (r) => ['plan', ...(r ? [r] : [])],
    writes: true,
  },
  {
    name: 'start',
    about: 'approve the plan so the build can begin',
    argv: () => ['start', '--no-dispatch'],
    writes: true,
  },
  { name: 'status', about: 'the full dashboard', argv: () => ['status'] },
  {
    name: 'story',
    args: '<id>',
    about: "one story's tests, attempts and last failure",
    argv: (r) => (r ? ['story', r.toUpperCase()] : 'which story? for example /story S03'),
  },
  { name: 'log', about: 'what happened, in order', argv: () => ['log', '-n', '30'] },
  { name: 'eta', about: 'how much is left, as a range', argv: () => ['eta'] },
  {
    name: 'retry',
    args: '<id>',
    about: 'put a parked story back in the queue',
    argv: (r) => (r ? ['retry', r.toUpperCase()] : 'which story? for example /retry S03'),
    writes: true,
  },
  {
    name: 'skip',
    args: '<id>',
    about: 'park a story yourself',
    argv: (r) => (r ? ['skip', r.toUpperCase()] : 'which story? for example /skip S03'),
    writes: true,
  },
  {
    name: 'recipe',
    args: '[example]',
    about: 'write RECIPE.md: blank, or wordcount-cli, habit-api, reading-list',
    argv: (r) => ['recipe', ...(r ? ['--example', r] : [])],
    writes: true,
  },
  {
    name: 'init',
    about: 'add Simmer to this repo',
    argv: () => ['init', '--visibility', 'private'],
    writes: true,
  },
  { name: 'doctor', about: 'check config, keys and repo settings', argv: () => ['doctor'] },
  { name: 'report', about: 'the morning report', argv: () => ['report'] },
  { name: 'clear', about: 'clear the screen' },
  { name: 'help', about: 'commands and keys' },
  { name: 'quit', about: 'leave (a running build stops after its current step)' },
];

/** Commands whose name starts with what was typed after the slash, best match first. */
export function matchSlash(input: string): Slash[] {
  if (!input.startsWith('/')) return [];
  const word = input.slice(1).split(' ')[0]!.toLowerCase();
  if (input.includes(' ')) return SLASH.filter((s) => s.name === word);
  const starts = SLASH.filter((s) => s.name.startsWith(word));
  const contains = SLASH.filter((s) => !s.name.startsWith(word) && s.name.includes(word));
  return [...starts, ...contains];
}

/** Split "/story s03" into the command and the rest; null when the name is unknown. */
export function parseSlash(input: string): { cmd: Slash; rest: string } | null {
  const m = /^\/(\S+)\s*(.*)$/.exec(input.trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  const cmd =
    SLASH.find((s) => s.name === name) ??
    (name === 'exit' || name === 'q' ? SLASH.find((s) => s.name === 'quit') : undefined);
  return cmd ? { cmd, rest: m[2]!.trim() } : null;
}
