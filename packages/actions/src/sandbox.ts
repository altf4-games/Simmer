import { spawnSync } from 'node:child_process';
import { BRAND } from '@simmer/core';

/**
 * The test sandbox (CLAUDE.md §6): no network, read-only root, no capabilities, no new privileges,
 * CPU/memory/pids/time limits. Dependencies are mounted read-only. No secrets are passed in.
 *
 * UNVERIFIED: that `--network none` behaves as designed on GitHub-hosted runners. The
 * phase0-docker workflow proves it; until it has run, docs/verified-facts.md says unknown.
 */
export interface SandboxSpec {
  workspace: string;
  image: string;
  command: string[];
  cpus?: number;
  memoryMb?: number;
  pids?: number;
}

export function dockerArgs(s: SandboxSpec): string[] {
  return [
    'run',
    '--rm',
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
    '1000:1000',
    // The workspace is a disposable copy: writable for test output and caches.
    '-v',
    `${s.workspace}:/work:rw`,
    // Installed dependencies are read-only.
    '-v',
    `${s.workspace}/node_modules:/work/node_modules:ro`,
    '-w',
    '/work',
    '-e',
    'CI=1',
    '-e',
    'HOME=/tmp',
    '-e',
    'NODE_OPTIONS=--max-old-space-size=1536',
    s.image,
    ...s.command,
  ];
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
  s: SandboxSpec,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
): SandboxResult {
  if (dockerAvailable()) {
    const r = spawnSync('docker', dockerArgs(s), {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    return {
      exitCode: r.status ?? 1,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      timedOut: r.error?.message.includes('ETIMEDOUT') ?? false,
      sandboxed: true,
    };
  }
  if (env[`${BRAND.envPrefix}UNSAFE_NO_SANDBOX`] !== '1') {
    return {
      exitCode: 125,
      stdout: '',
      stderr: `Docker is not available, so generated code cannot be tested in the sandbox. Install Docker, or for local development only set ${BRAND.envPrefix}UNSAFE_NO_SANDBOX=1.`,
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
    maxBuffer: 32 * 1024 * 1024,
    env: { PATH: env.PATH ?? '', HOME: s.workspace, CI: '1' },
  });
  return {
    exitCode: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    timedOut: r.signal === 'SIGTERM',
    sandboxed: false,
  };
}
