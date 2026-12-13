import { execFileSync } from 'node:child_process';
import { BRAND } from '@simmer/core';

/** Branches Simmer may ever push. The publish job refuses anything else (CLAUDE.md §6). */
export const WRITABLE_BRANCHES: readonly string[] = [BRAND.stateBranch, BRAND.workBranch];

export class GitError extends Error {}

export function git(
  cwd: string,
  args: string[],
  opts: { input?: string; allowFail?: boolean } = {},
): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      input: opts.input,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
  } catch (e) {
    if (opts.allowFail) return '';
    const err = e as { stderr?: string; message: string };
    throw new GitError(`git ${args[0]} failed: ${(err.stderr ?? err.message).trim()}`);
  }
}

export function assertWritable(branch: string): void {
  if (!WRITABLE_BRANCHES.includes(branch)) {
    throw new GitError(
      `refusing to write to "${branch}": ${BRAND.name} only writes ${WRITABLE_BRANCHES.join(' and ')}`,
    );
  }
}

export function currentBranch(cwd: string): string {
  // symbolic-ref also works on an unborn branch (a fresh orphan state branch has no commits).
  return git(cwd, ['symbolic-ref', '--short', 'HEAD']);
}

export function headSha(cwd: string): string {
  return git(cwd, ['rev-parse', 'HEAD']);
}

/** Commit everything staged by `paths` (or all changes). Returns the new sha, or null if no change. */
export function commit(cwd: string, message: string, paths: string[] = ['-A']): string | null {
  assertWritable(currentBranch(cwd));
  git(cwd, ['add', ...(paths[0] === '-A' ? ['-A'] : ['--', ...paths])]);
  const staged = git(cwd, ['diff', '--cached', '--name-only']);
  if (!staged) return null;
  git(cwd, [
    '-c',
    `user.name=${process.env.GIT_AUTHOR_NAME ?? `${BRAND.name} bot`}`,
    '-c',
    `user.email=${process.env.GIT_AUTHOR_EMAIL ?? 'simmer-bot@users.noreply.github.com'}`,
    'commit',
    '-q',
    '-m',
    message,
  ]);
  return headSha(cwd);
}

/** Push the current branch. Never force. */
export function push(cwd: string, remote = 'origin'): void {
  const branch = currentBranch(cwd);
  assertWritable(branch);
  git(cwd, ['push', '-q', remote, `HEAD:refs/heads/${branch}`]);
}

/** Check out `branch` in `cwd`, creating it as an orphan (empty) branch if it does not exist. */
export function checkoutOrCreate(
  cwd: string,
  branch: string,
  opts: { orphan?: boolean; from?: string } = {},
): void {
  const local = git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
    allowFail: true,
  });
  const remote = git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], {
    allowFail: true,
  });
  if (local) git(cwd, ['checkout', '-q', branch]);
  else if (remote) git(cwd, ['checkout', '-q', '-b', branch, `origin/${branch}`]);
  else if (opts.orphan) {
    git(cwd, ['checkout', '-q', '--orphan', branch]);
    git(cwd, ['rm', '-rq', '--cached', '.'], { allowFail: true });
  } else git(cwd, ['checkout', '-q', '-b', branch, ...(opts.from ? [opts.from] : [])]);
}

export function listFiles(cwd: string): string[] {
  return git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter(Boolean);
}
