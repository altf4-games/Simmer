import { describe, expect, it } from 'vitest';
import { containerUser, dockerArgs } from '../src/sandbox.ts';

const spec = { workspace: '/tmp/ws', image: 'node:22-alpine', command: ['true'] };

describe('docker sandbox user', () => {
  it('runs as the owner of the workspace copy (1001 on hosted runners)', () => {
    const args = dockerArgs({ ...spec, user: { uid: 1001, gid: 118 } });
    expect(args[args.indexOf('--user') + 1]).toBe('1001:118');
  });

  it('never runs the container as root', () => {
    expect(containerUser({ uid: 0, gid: 0 })).toBe('1000:1000');
  });

  it('has a name to kill it by and a time limit of its own inside the container', () => {
    const args = dockerArgs({ ...spec, name: 'simmer-test-1', seconds: 600 });
    expect(args[args.indexOf('--name') + 1]).toBe('simmer-test-1');
    expect(args.slice(args.indexOf(spec.image) + 1)).toEqual([
      'timeout',
      '-s',
      'KILL',
      '600',
      'true',
    ]);
  });

  it('keeps the isolation flags', () => {
    const args = dockerArgs(spec);
    for (const f of ['--read-only', '--cap-drop', 'no-new-privileges', '--pids-limit'])
      expect(args).toContain(f);
    expect(args[args.indexOf('--network') + 1]).toBe('none');
  });
});

describe('the workspace mount', () => {
  it('is absolute, so Docker mounts the folder and not a named volume (the workflow passes `work`)', () => {
    const args = dockerArgs({ workspace: 'work', image: 'node:22-alpine', command: ['true'] });
    const mounts = args.filter((_, i) => args[i - 1] === '-v');
    expect(mounts.length).toBeGreaterThan(1);
    for (const m of mounts) expect(m.startsWith('/')).toBe(true);
    expect(mounts[0]).toBe(`${process.cwd()}/work:/work:rw`);
  });
});
