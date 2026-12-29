import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namespaceAvailable, runSandboxed } from '../src/sandbox.ts';

// Runs only where unprivileged user namespaces work (most Linux desktops and CI runners).
const ns = namespaceAvailable();

describe.skipIf(!ns)('namespace sandbox (no Docker, no root)', () => {
  it('hides secrets, home, other temp files and the network from the test command', () => {
    const root = mkdtempSync(join(tmpdir(), 'simmer-ns-'));
    const work = join(root, 'work');
    const secretDir = join(root, 'secret');
    mkdirSync(work);
    mkdirSync(secretDir);
    writeFileSync(join(secretDir, 'key.txt'), 'gsk_secret_value');
    const probe = `
      const fs = require('fs');
      const r = {};
      r.secretFile = fs.existsSync(${JSON.stringify(join(secretDir, 'key.txt'))});
      r.home = fs.existsSync(${JSON.stringify(join(homedir(), '.claude'))}) || fs.existsSync(${JSON.stringify(homedir())} + '/.bashrc');
      r.env = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/.test(k));
      try { fs.writeFileSync('/usr/simmer-probe', 'x'); r.writeUsr = true; } catch { r.writeUsr = false; }
      fs.writeFileSync('result.json', JSON.stringify(r));
      require('net').connect(443, '1.1.1.1').on('error', (e) => { r.net = e.code; fs.writeFileSync('result.json', JSON.stringify(r)); }).on('connect', () => { r.net = 'connected'; fs.writeFileSync('result.json', JSON.stringify(r)); process.exit(0); });
    `;
    const before = process.env.SIMMER_TEST_SECRET_KEY;
    process.env.SIMMER_TEST_SECRET_KEY = 'should-not-leak';
    try {
      const r = runSandboxed(
        { workspace: work, image: 'unused', command: ['node', '-e', probe] },
        30_000,
        { ...process.env },
      );
      expect(r.sandboxed).toBe(true);
      const res = JSON.parse(readFileSync(join(work, 'result.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(res).toMatchObject({ secretFile: false, home: false, env: [], writeUsr: false });
      expect(res.net).not.toBe('connected');
    } finally {
      if (before === undefined) delete process.env.SIMMER_TEST_SECRET_KEY;
      else process.env.SIMMER_TEST_SECRET_KEY = before;
    }
  });

  it('passes the exit code through', () => {
    const work = mkdtempSync(join(tmpdir(), 'simmer-ns-'));
    expect(
      runSandboxed(
        { workspace: work, image: 'unused', command: ['node', '-e', 'process.exit(3)'] },
        30_000,
      ).exitCode,
    ).toBe(3);
  });
});

describe.skipIf(!ns)('namespace sandbox limits', () => {
  // A planner-written test once ran `npm test` inside a test: vitest started itself without end and,
  // with no cap, filled the machine's memory. The cap must stop a fork storm.
  it('caps how many processes a test run can start', () => {
    const work = mkdtempSync(join(tmpdir(), 'simmer-ns-bomb-'));
    const script =
      'i=0; ok=0; while [ $i -lt 1500 ]; do i=$((i+1)); if sleep 20 2>/dev/null & then ok=$((ok+1)); fi; done 2>/dev/null; echo $ok > forks.txt';
    const started = Date.now();
    const r = runSandboxed(
      { workspace: work, image: 'unused', command: ['/bin/sh', '-c', script] },
      60_000,
      { ...process.env },
    );
    expect(r.sandboxed).toBe(true);
    const text = (() => {
      try {
        return readFileSync(join(work, 'forks.txt'), 'utf8');
      } catch {
        return '0';
      }
    })();
    expect(Number(text.trim())).toBeLessThan(1500);
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 90_000);
});

describe.skipIf(!ns)('namespace sandbox and the frozen tests', () => {
  it('cannot be rewritten by the code under test', () => {
    const work = mkdtempSync(join(tmpdir(), 'simmer-ns-frozen-'));
    mkdirSync(join(work, 'tests/acceptance'), { recursive: true });
    writeFileSync(join(work, 'tests/acceptance/a.test.ts'), 'original');
    runSandboxed(
      {
        workspace: work,
        image: 'unused',
        command: ['/bin/sh', '-c', 'echo x > tests/acceptance/a.test.ts; echo ran > ran.txt'],
      },
      30_000,
      { ...process.env },
    );
    expect(readFileSync(join(work, 'ran.txt'), 'utf8').trim()).toBe('ran');
    expect(readFileSync(join(work, 'tests/acceptance/a.test.ts'), 'utf8')).toBe('original');
  });
});
