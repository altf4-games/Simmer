import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '@simmer/core';
import { git } from '@simmer/actions';
import { CliError, warn } from './ui.ts';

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

/**
 * The visible local folder (simmer-build). Repos set up before 0.1.7 have it hidden as .simmer,
 * where people could not find their code; it is moved the first time Simmer runs there, unless a
 * build is running from it (moving its worktrees would pull them out from under it).
 */
export function localBase(root: string): string {
  const now = join(root, BRAND.localDir);
  const old = join(root, BRAND.oldLocalDir);
  if (existsSync(now) || !existsSync(old)) return now;
  try {
    const pid = Number(readFileSync(join(old, 'run.pid'), 'utf8').trim());
    if (pid > 0) {
      process.kill(pid, 0);
      return old;
    }
  } catch {
    // no pid file, or the process is gone: safe to move
  }
  renameSync(old, now);
  const trees = ['state', 'work']
    .map((d) => join(now, d))
    .filter((d) => existsSync(join(d, '.git')));
  if (trees.length) git(root, ['worktree', 'repair', ...trees], { allowFail: true });
  const gi = join(root, '.gitignore');
  const line = `${BRAND.localDir}/`;
  if (existsSync(gi) && !readFileSync(gi, 'utf8').split('\n').includes(line))
    appendFileSync(gi, `\n# ${BRAND.name}: the build (simmer-build/work is your code)\n${line}\n`);
  return now;
}

export function paths(root: string): RepoPaths {
  const base = localBase(root);
  return { root, state: join(base, 'state'), work: join(base, 'work'), out: join(base, 'out') };
}

function hasRef(root: string, ref: string): boolean {
  return git(root, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true }) !== '';
}

/**
 * Make sure `simmer-build/state` and `simmer-build/work` are worktrees of the two Simmer branches, creating
 * the branches if needed (state as an empty orphan, work from the default branch).
 */
export function ensureWorktrees(root: string, opts: { create: boolean }): RepoPaths {
  const p = paths(root);
  mkdirSync(localBase(root), { recursive: true });
  git(root, ['fetch', '-q', 'origin'], { allowFail: true });
  for (const [dir, branch] of [
    [p.state, BRAND.stateBranch],
    [p.work, BRAND.workBranch],
  ] as const) {
    if (existsSync(join(dir, '.git'))) {
      syncWithOrigin(root, dir, branch);
      continue;
    }
    if (hasRef(root, `refs/heads/${branch}`)) git(root, ['worktree', 'add', '-q', dir, branch]);
    else if (hasRef(root, `refs/remotes/origin/${branch}`))
      git(root, ['worktree', 'add', '-q', '-b', branch, dir, `origin/${branch}`]);
    else if (!opts.create)
      throw new CliError(
        `branch ${branch} does not exist yet. Run \`${BRAND.bin} init\` and \`${BRAND.bin} plan\` first.`,
      );
    else if (!hasRef(root, 'HEAD')) {
      // A brand-new repository has no commit to branch from. Start both Simmer branches from one
      // empty commit of their own; the user's branch is not touched.
      git(root, ['branch', branch, emptyRootCommit(root)]);
      git(root, ['worktree', 'add', '-q', dir, branch]);
    } else if (branch === BRAND.stateBranch) {
      git(root, ['worktree', 'add', '-q', '--detach', dir]);
      git(dir, ['checkout', '-q', '--orphan', branch]);
      git(dir, ['rm', '-rqf', '.'], { allowFail: true });
    } else git(root, ['worktree', 'add', '-q', '-b', branch, dir]);
  }
  return p;
}

/** An empty commit (no parent, empty tree), made once and reused for both branches. */
function emptyRootCommit(root: string): string {
  const existing = git(
    root,
    ['rev-parse', '--verify', '--quiet', `refs/heads/${BRAND.stateBranch}`],
    {
      allowFail: true,
    },
  );
  if (existing) return existing;
  const tree = git(root, ['hash-object', '-t', 'tree', '--stdin'], { input: '' });
  return git(
    root,
    [
      '-c',
      `user.name=${git(root, ['config', 'user.name'], { allowFail: true }) || BRAND.name}`,
      '-c',
      `user.email=${git(root, ['config', 'user.email'], { allowFail: true }) || 'noreply@localhost'}`,
      'commit-tree',
      tree,
      '-m',
      `${BRAND.bin}: start`,
    ],
    {},
  );
}

/** owner/name from the origin remote, when it is a GitHub URL. */
export function githubRepo(root: string): string | null {
  const url = git(root, ['remote', 'get-url', 'origin'], { allowFail: true });
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  return m?.[1] ?? null;
}

/**
 * Names of the repository's Actions secrets via `gh` (names only; values are never readable).
 * Null when gh is missing, not logged in, or the remote is not on GitHub.
 */
export function repoSecretNames(root: string): string[] | null {
  const repo = githubRepo(root);
  if (!repo) return null;
  try {
    const out = execFileSync(
      'gh',
      ['secret', 'list', '--repo', repo, '--json', 'name', '-q', '.[].name'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 20_000,
      },
    );
    return out.split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Bring a local worktree up to date with GitHub. The branches have no upstream, so the old
 * `git pull` always failed quietly: commands then edited stale state and never reached the ticks
 * (seen live: `simmer retry` and `simmer stop` had no effect on an Actions build).
 */
export function syncWithOrigin(root: string, dir: string, branch: string): void {
  const remote = `refs/remotes/origin/${branch}`;
  if (!hasRef(root, remote)) return;
  const local = git(dir, ['rev-parse', 'HEAD'], { allowFail: true }).trim();
  const theirs = git(root, ['rev-parse', remote], { allowFail: true }).trim();
  if (!local || !theirs || local === theirs) return;
  const base = git(root, ['merge-base', local, theirs], { allowFail: true }).trim();
  if (base === theirs) return; // only local commits: they are pushed by the command that made them
  if (base === local) {
    git(dir, ['merge', '-q', '--ff-only', theirs], { allowFail: true });
    return;
  }
  // Diverged. GitHub's side has the ticks' results; local commits are kept on a backup branch.
  if (git(dir, ['status', '--porcelain'], { allowFail: true }).trim()) {
    warn(`${dir} has uncommitted changes and differs from GitHub; leaving it as it is.`);
    return;
  }
  const backup = `${branch}-local-${Date.now()}`;
  git(root, ['branch', '-q', backup, local], { allowFail: true });
  git(dir, ['reset', '-q', '--hard', theirs], { allowFail: true });
  warn(
    `${branch} had changed on GitHub and here; using GitHub's. Local commits kept on ${backup}.`,
  );
}

/** Push the state branch after a command changed it, when the build runs on GitHub. */
export function pushState(root: string): boolean | null {
  if (!hasRef(root, `refs/remotes/origin/${BRAND.stateBranch}`)) return null;
  // git() with allowFail turns a failure into '', so catch the error instead.
  let pushed = true;
  try {
    git(root, ['push', '-q', 'origin', `${BRAND.stateBranch}:${BRAND.stateBranch}`]);
  } catch {
    pushed = false;
  }
  if (pushed) git(root, ['fetch', '-q', 'origin', BRAND.stateBranch], { allowFail: true });
  else
    warn(
      `could not push ${BRAND.stateBranch} (a tick may have just written it). Run the command again.`,
    );
  return pushed;
}
