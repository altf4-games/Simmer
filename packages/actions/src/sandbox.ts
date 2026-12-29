import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { BRAND } from '@simmer/core';

/**
 * The test sandbox (CLAUDE.md §6): no network, read-only root, no capabilities, no new privileges,
 * CPU/memory/pids/time limits. Dependencies are mounted read-only. No secrets are passed in.
 * `--network none` was proven on a GitHub-hosted runner by the phase0-docker workflow on
 * 2026-12-14 (docs/verified-facts.md).
 */
export interface SandboxSpec {
  workspace: string;
  image: string;
  command: string[];
  cpus?: number;
  memoryMb?: number;
  pids?: number;
  /** Host user to run as; defaults to the current process's. */
  user?: { uid: number; gid: number };
  /** Container name, so a run that outlives its time limit can be killed. */
  name?: string;
  /** Wall clock inside the container: holds even if this process dies. */
  seconds?: number;
}

/** Writable cache folders inside the otherwise read-only node_modules (created by prepare). */
export const CACHE_DIRS = ['node_modules/.vite', 'node_modules/.vite-temp', 'node_modules/.cache'];
/** The frozen tests and the harness: read-only, so code under test cannot rewrite its own exam. */
export const HARNESS_DIR = '.simmer-harness';
export function protectedDirs(workspace: string): string[] {
  return ['tests/acceptance', HARNESS_DIR].filter((d) => existsSync(join(workspace, d)));
}
/**
 * Parents of the read-only folders, mounted on themselves. A folder that merely contains a mount
 * can still be renamed, so code could move `tests` away and put its own in its place; a folder
 * that is a mount cannot.
 */
export function pinnedDirs(workspace: string): string[] {
  return protectedDirs(workspace)
    .filter((d) => d.includes('/'))
    .map((d) => dirname(d));
}
export function cacheDirs(workspace: string): string[] {
  return CACHE_DIRS.filter((d) => existsSync(join(workspace, d)));
}

/**
 * The container runs as the user that owns the workspace copy, so tests can write their results
 * there: 1001 on GitHub's hosted runners, often 1000 on a laptop. Never as root: a host running
 * as root gets 1000:1000 instead (the workspace is then made writable for it before the run).
 */
export function containerUser(
  host: { uid: number; gid: number } = {
    uid: process.getuid?.() ?? 1000,
    gid: process.getgid?.() ?? 1000,
  },
): string {
  return host.uid === 0 ? '1000:1000' : `${host.uid}:${host.gid}`;
}

export function dockerArgs(spec: SandboxSpec): string[] {
  // Docker reads a relative `-v work:/work` as a named volume, not a folder: the tests would run
  // on an empty volume (seen live on Actions, where the workflow passes `--work work`).
  const s = { ...spec, workspace: resolve(spec.workspace) };
  return [
    'run',
    '--rm',
    '--init',
    ...(s.name ? ['--name', s.name] : []),
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    String(s.pids ?? 256),
    '--memory',
    `${s.memoryMb ?? 2048}m`,
    '--cpus',
    String(s.cpus ?? 2),
    '--tmpfs',
    '/tmp:rw,size=256m',
    '--user',
    containerUser(s.user ?? undefined),
    // The workspace is a disposable copy: writable for test output and caches.
    '-v',
    `${s.workspace}:/work:rw`,
    // Installed dependencies are read-only, except tool caches (vitest writes node_modules/.vite).
    '-v',
    `${s.workspace}/node_modules:/work/node_modules:ro`,
    ...cacheDirs(s.workspace).flatMap((d) => ['-v', `${s.workspace}/${d}:/work/${d}:rw`]),
    ...pinnedDirs(s.workspace).flatMap((d) => ['-v', `${s.workspace}/${d}:/work/${d}:rw`]),
    ...protectedDirs(s.workspace).flatMap((d) => ['-v', `${s.workspace}/${d}:/work/${d}:ro`]),
    '-w',
    '/work',
    '-e',
    'CI=1',
    '-e',
    'HOME=/tmp',
    '-e',
    'NODE_OPTIONS=--max-old-space-size=1536',
    s.image,
    ...(s.seconds ? ['timeout', '-s', 'KILL', String(s.seconds)] : []),
    ...s.command,
  ];
}

/**
 * Second backend, for Linux machines without Docker (no root needed): unprivileged user, mount,
 * network and PID namespaces. The command runs in a fresh root holding only the system
 * directories (read-only), the Node install (read-only), the dependencies (read-only) and the
 * workspace (read-write), each at its own absolute path so symlinks still resolve. Home, other
 * files in /tmp, credentials and the parent environment are not there at all. The network
 * namespace has only a downed loopback. Weaker than Docker: no memory limit, and system
 * directories are readable. A process cap and a wall clock are set inside the namespace, so they
 * hold even when the caller dies (an orphaned fork bomb once filled the machine's memory).
 */
export const NAMESPACE_SCRIPT = `set -e
WORK=$1; shift; RO=$1; shift; RW=$1; shift; NPROC=$1; shift; SECS=$1; shift
R=/mnt
mount -t tmpfs -o size=64m tmpfs "$R"
for d in /usr /bin /lib /lib64 /lib32 /sbin /etc; do
  [ -e "$d" ] || continue
  if [ -L "$d" ]; then ln -s "$(readlink "$d")" "$R$d"
  else mkdir -p "$R$d"; mount --rbind "$d" "$R$d"; mount -o remount,bind,ro "$R$d" 2>/dev/null || true; fi
done
mkdir -p "$R/proc" "$R/dev" "$R/tmp"
mount -t proc proc "$R/proc"
mount --rbind /dev "$R/dev"
mount -t tmpfs -o size=256m tmpfs "$R/tmp"
mkdir -p "$R$WORK"; mount --bind "$WORK" "$R$WORK"
# Pinned before the read-only mounts inside it (see pinnedDirs).
if [ -d "$WORK/tests/acceptance" ]; then mount --bind "$WORK/tests" "$R$WORK/tests"; fi
OLDIFS=$IFS; IFS=:
for p in $RO; do
  [ -n "$p" ] && [ -e "$p" ] || continue
  mkdir -p "$R$p"; mount --bind "$p" "$R$p"; mount -o remount,bind,ro "$R$p"
done
for p in $RW; do
  [ -n "$p" ] && [ -d "$p" ] || continue
  mount --bind "$p" "$R$p"
done
IFS=$OLDIFS
cd /
# Limits that hold even if the parent dies: a process cap (RLIMIT_NPROC counts all of this user's
# threads, so the caller passes its current count plus headroom) and a hard wall clock.
prlimit --nproc="$NPROC" --pid $$
# Building this root needed admin rights inside the namespace. The command gets none of them, or it
# could remount the frozen tests writable or leave the chroot.
exec timeout -s KILL "$SECS" chroot "$R" /usr/bin/setpriv --bounding-set=-all --inh-caps=-all --no-new-privs /usr/bin/env -i PATH="$SBX_PATH" HOME=/tmp CI=1 NODE_OPTIONS=--max-old-space-size=1536 /bin/sh -c 'cd "$0" && exec "$@"' "$WORK" "$@"`;

/** Headroom of threads a test run may add on top of what this user already runs. */
export const NAMESPACE_EXTRA_THREADS = 512;

/** Threads this user runs now (RLIMIT_NPROC counts threads per user, across the machine). */
export function userThreads(): number {
  try {
    const out = execFileSync('ps', ['-L', '-u', String(process.getuid?.() ?? 0), '--no-headers'], {
      encoding: 'utf8',
      timeout: 5_000,
    });
    return out.split('\n').filter(Boolean).length;
  } catch {
    return 2048; // unknown: a generous cap is still a cap
  }
}

export function namespaceArgs(
  s: SandboxSpec,
  readOnly: string[],
  limits: { nproc: number; seconds: number } = {
    nproc: userThreads() + NAMESPACE_EXTRA_THREADS,
    seconds: 600,
  },
): string[] {
  return [
    '--user',
    '--map-root-user',
    '--net',
    '--mount',
    '--pid',
    '--fork',
    '--kill-child',
    'sh',
    '-c',
    NAMESPACE_SCRIPT,
    'sandbox',
    s.workspace,
    readOnly.join(':'),
    cacheDirs(s.workspace)
      .map((d) => join(s.workspace, d))
      .join(':'),
    String(limits.nproc),
    String(limits.seconds),
    ...s.command,
  ];
}

/** Paths the test command needs read-only: Node itself, and dependencies living outside the workspace. */
export function namespaceReadOnly(workspace: string): string[] {
  const nodeDir = dirname(dirname(realpathSync(process.execPath)));
  const out = new Set<string>([nodeDir]);
  const nm = join(workspace, 'node_modules');
  if (existsSync(nm)) {
    const real = realpathSync(nm);
    out.add(real.startsWith(workspace + sep) ? nm : real);
  }
  for (const d of protectedDirs(workspace)) out.add(join(workspace, d));
  return [...out].filter((p) => !p.includes(':'));
}

let nsProbe: boolean | null = null;
export function namespaceAvailable(): boolean {
  if (process.platform !== 'linux') return false;
  nsProbe ??=
    spawnSync('unshare', ['--user', '--map-root-user', '--net', '--mount', 'true'], {
      timeout: 10_000,
    }).status === 0;
  return nsProbe;
}

export interface SandboxResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  sandboxed: boolean;
}

export function dockerAvailable(): boolean {
  const r = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return r.status === 0;
}

/**
 * Run the test command in the sandbox. Without Docker this refuses, unless
 * SIMMER_UNSAFE_NO_SANDBOX=1 is set (local development only; CI never sets it).
 */
export function runSandboxed(
  spec: SandboxSpec,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
): SandboxResult {
  const s = { ...spec, workspace: resolve(spec.workspace) };
  if (dockerAvailable()) {
    // As root on the host, the container still runs as 1000: let it write the disposable copy.
    if ((s.user?.uid ?? process.getuid?.()) === 0) {
      spawnSync('chmod', ['-R', 'a+rwX', s.workspace], { stdio: 'ignore' });
    }
    const name = `${BRAND.bin}-test-${process.pid}-${Date.now()}`;
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    const started = Date.now();
    const r = spawnSync('docker', dockerArgs({ ...s, name, seconds }), {
      encoding: 'utf8',
      // The limit inside the container ends the run; this one is for a client that hangs. SIGTERM
      // would be passed on to the container and ignored there, so the client is killed outright.
      timeout: timeoutMs + 15_000,
      killSignal: 'SIGKILL',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (r.error) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30_000 });
    return {
      exitCode: r.status ?? 1,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      timedOut: !!r.error || (r.status === 137 && Date.now() - started >= timeoutMs),
      sandboxed: true,
    };
  }
  if (env[`${BRAND.envPrefix}SANDBOX`] !== 'docker-only' && namespaceAvailable()) {
    const ro = namespaceReadOnly(s.workspace);
    const r = spawnSync(
      'unshare',
      namespaceArgs(s, ro, {
        nproc: userThreads() + NAMESPACE_EXTRA_THREADS,
        seconds: Math.max(5, Math.ceil(timeoutMs / 1000) + 5),
      }),
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 32 * 1024 * 1024,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          SBX_PATH: `${dirname(realpathSync(process.execPath))}:/usr/bin:/bin`,
        },
      },
    );
    return {
      exitCode: r.status ?? 1,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      timedOut: r.signal === 'SIGKILL',
      sandboxed: true,
    };
  }
  if (env[`${BRAND.envPrefix}UNSAFE_NO_SANDBOX`] !== '1') {
    return {
      exitCode: 125,
      stdout: '',
      stderr: `No sandbox is available (Docker, or Linux user namespaces), so generated code cannot be tested safely. Install Docker, or for local development only set ${BRAND.envPrefix}UNSAFE_NO_SANDBOX=1.`,
      timedOut: false,
      sandboxed: false,
    };
  }
  // Unsafe fallback: run with a scrubbed environment (no secrets), still with a timeout.
  const [cmd, ...args] = s.command;
  const r = spawnSync(cmd!, args, {
    cwd: s.workspace,
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 32 * 1024 * 1024,
    env: { PATH: env.PATH ?? '', HOME: s.workspace, CI: '1' },
  });
  return {
    exitCode: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    timedOut: r.signal === 'SIGKILL',
    sandboxed: false,
  };
}
