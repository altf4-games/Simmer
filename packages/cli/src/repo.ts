import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '@simmer/core';
import { git } from '@simmer/actions';
import { CliError } from './ui.ts';

/** Paths Simmer uses inside the user's repository when running from a laptop. */
export interface RepoPaths {
  root: string;
  /** Worktree of the state branch. */
  state: string;
  /** Worktree of the work branch. */
  work: string;
  /** Scratch directory for tick artifacts. */
  out: string;
}

export function repoRoot(cwd = process.cwd()): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new CliError(`not inside a git repository. Run ${BRAND.bin} from your project's repo.`);
  }
}

export function paths(root: string): RepoPaths {
  const base = join(root, `.${BRAND.bin}`);
  return { root, state: join(base, 'state'), work: join(base, 'work'), out: join(base, 'out') };
}

function hasRef(root: string, ref: string): boolean {
  return git(root, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true }) !== '';
}

/**
 * Make sure `.simmer/state` and `.simmer/work` are worktrees of the two Simmer branches, creating
 * the branches if needed (state as an empty orphan, work from the default branch).
 */
export function ensureWorktrees(root: string, opts: { create: boolean }): RepoPaths {
  const p = paths(root);
  mkdirSync(join(root, `.${BRAND.bin}`), { recursive: true });
  git(root, ['fetch', '-q', 'origin'], { allowFail: true });
  for (const [dir, branch] of [
    [p.state, BRAND.stateBranch],
    [p.work, BRAND.workBranch],
  ] as const) {
    if (existsSync(join(dir, '.git'))) {
      git(dir, ['pull', '-q', '--ff-only'], { allowFail: true });
      continue;
    }
    if (hasRef(root, `refs/heads/${branch}`)) git(root, ['worktree', 'add', '-q', dir, branch]);
    else if (hasRef(root, `refs/remotes/origin/${branch}`))
      git(root, ['worktree', 'add', '-q', '-b', branch, dir, `origin/${branch}`]);
    else if (!opts.create)
      throw new CliError(
        `branch ${branch} does not exist yet. Run \`${BRAND.bin} init\` and \`${BRAND.bin} plan\` first.`,
      );
    else if (branch === BRAND.stateBranch) {
      git(root, ['worktree', 'add', '-q', '--detach', dir]);
      git(dir, ['checkout', '-q', '--orphan', branch]);
      git(dir, ['rm', '-rqf', '.'], { allowFail: true });
    } else git(root, ['worktree', 'add', '-q', '-b', branch, dir]);
  }
  return p;
}

/** owner/name from the origin remote, when it is a GitHub URL. */
export function githubRepo(root: string): string | null {
  const url = git(root, ['remote', 'get-url', 'origin'], { allowFail: true });
  const m = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(url);
  return m?.[1] ?? null;
}
