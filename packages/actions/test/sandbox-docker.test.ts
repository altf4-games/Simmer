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

  it('keeps the isolation flags', () => {
    const args = dockerArgs(spec);
    for (const f of ['--read-only', '--cap-drop', 'no-new-privileges', '--pids-limit'])
      expect(args).toContain(f);
    expect(args[args.indexOf('--network') + 1]).toBe('none');
  });
});
