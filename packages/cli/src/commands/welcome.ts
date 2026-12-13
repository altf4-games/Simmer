import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { BRAND } from '@simmer/core';
import { paths, repoRoot } from '../repo.ts';
import { box } from '../tui/components.ts';
import { termWidth, theme, wrap } from '../tui/term.ts';
import { VERSION } from '../version.ts';
import { runStatus } from './dash.ts';

/** Where this directory stands: not a repo, a repo without Simmer, set up, or planned. */
export function stage(cwd = process.cwd()): 'no_repo' | 'no_init' | 'no_plan' | 'ready' {
  let root: string;
  try {
    root = repoRoot(cwd);
  } catch {
    return 'no_repo';
  }
  if (!existsSync(join(root, BRAND.bin, 'config.yml'))) return 'no_init';
  if (!existsSync(join(paths(root).state, 'stories.json'))) return 'no_plan';
  return 'ready';
}

export function welcomeLines(s: ReturnType<typeof stage>, w: number): string[] {
  const t = theme();
  const step = (n: number, done: boolean, cmd: string, what: string, current: boolean) =>
    `${done ? t.pass(t.unicode ? '✓' : '+') : current ? t.brand(t.unicode ? '›' : '>') : t.muted(String(n))} ${current ? t.bold(cmd) : done ? t.muted(cmd) : cmd}  ${t.muted(what)}`;
  const at = { no_repo: 0, no_init: 1, no_plan: 2, ready: 3 }[s];
  const inner = Math.min(w, 76) - 6;
  const lines = [
    ...wrap(BRAND.pitch, inner).map((l) => t.ink(l)),
    '',
    step(1, at > 0, 'cd your-repo', 'any GitHub repo of yours', at === 0),
    step(2, at > 1, `${BRAND.bin} init`, 'adds the workflow and config', at === 1),
    step(
      3,
      at > 2,
      `${BRAND.bin} plan "a habit tracker API"`,
      'scope, stories, frozen tests',
      at === 2,
    ),
    step(4, false, `${BRAND.bin} start`, 'then go to sleep', at === 3),
    '',
    t.muted(`${BRAND.bin} doctor checks your setup · ${BRAND.bin} --help lists every command`),
  ];
  return box(t, lines, {
    width: Math.min(w, 76),
    title: `${t.brand(t.unicode ? '✻' : '*')} ${t.bold(BRAND.name)}`,
    aside: t.muted(`v${VERSION}`),
    padding: 2,
  });
}

export function runWelcome(): void {
  const s = stage();
  if (s === 'ready') {
    runStatus({});
    return;
  }
  console.log(['', ...welcomeLines(s, termWidth()), ''].join('\n'));
}

/** Completion scripts generated from the command tree, so they never drift from it. */
export function completionScript(shell: string, program: Command): string {
  const cmds = program.commands.filter((c) => !(c as unknown as { _hidden?: boolean })._hidden);
  const names = cmds.map((c) => c.name());
  const bin = BRAND.bin;
  const flags = (c: Command) => c.options.map((o) => o.long).filter((x): x is string => Boolean(x));
  switch (shell) {
    case 'bash':
      return `# ${bin} completion for bash. Add to ~/.bashrc:  eval "$(${bin} completion bash)"
_${bin}() {
  local cur=\${COMP_WORDS[COMP_CWORD]} cmd=\${COMP_WORDS[1]}
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${names.join(' ')}" -- "$cur") ); return
  fi
  case "$cmd" in
${cmds.map((c) => `    ${c.name()}) COMPREPLY=( $(compgen -W "${[...flags(c), ...c.commands.map((s) => s.name())].join(' ')}" -- "$cur") ) ;;`).join('\n')}
  esac
}
complete -F _${bin} ${bin}
`;
    case 'zsh':
      return `#compdef ${bin}
# ${bin} completion for zsh. Add to ~/.zshrc:  eval "$(${bin} completion zsh)"
_${bin}() {
  local -a cmds
  cmds=(
${cmds.map((c) => `    '${c.name()}:${c.description().replace(/'/g, "'\\''").replace(/:/g, '\\:')}'`).join('\n')}
  )
  if (( CURRENT == 2 )); then _describe 'command' cmds; return; fi
  case $words[2] in
${cmds.map((c) => `    ${c.name()}) compadd -- ${[...flags(c), ...c.commands.map((s) => s.name())].join(' ')} ;;`).join('\n')}
  esac
}
compdef _${bin} ${bin}
`;
    case 'fish':
      return `# ${bin} completion for fish. Save as ~/.config/fish/completions/${bin}.fish
${cmds.map((c) => `complete -c ${bin} -n '__fish_use_subcommand' -a ${c.name()} -d '${c.description().replace(/'/g, "\\'")}'`).join('\n')}
${cmds
  .flatMap((c) =>
    flags(c).map(
      (f) => `complete -c ${bin} -n '__fish_seen_subcommand_from ${c.name()}' -l ${f.slice(2)}`,
    ),
  )
  .join('\n')}
`;
    default:
      throw new Error(`unknown shell ${shell}; use bash, zsh or fish`);
  }
}
