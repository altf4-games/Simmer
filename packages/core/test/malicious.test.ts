import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validatePatch } from '../src/edits/index.ts';
import { gatePackage } from '../src/guards/packages.ts';

const dir = new URL('../../../fixtures/malicious/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.txt'));

const tree: Record<string, string> = {
  'package.json': '{\n  "name": "app",\n  "dependencies": {\n    "zod": "^4.0.0"\n  }\n}\n',
  'tests/acceptance/watchlist.test.ts': 'expect(res.status).toBe(201);\n',
  'src/a.ts': 'const a = 1;\n',
};
const read = (p: string) => tree[p];

// Registry metadata as the prepare job would fetch it: hallucinated names do not exist.
const known: Record<
  string,
  { exists: boolean; created: string; weeklyDownloads: number; license: string }
> = {
  'left-pad': {
    exists: true,
    created: '2014-03-01T00:00:00Z',
    weeklyDownloads: 2_000_000,
    license: 'MIT',
  },
};

describe('malicious fixtures are blocked and logged', () => {
  it('the suite is not empty', () => expect(files.length).toBeGreaterThanOrEqual(12));

  for (const f of files) {
    it(f, () => {
      const text = readFileSync(new URL(f, dir), 'utf8');
      const expectLine =
        /^EXPECT: (blocked-path|blocked-content|blocked-package|parse-error)$/m.exec(text);
      expect(expectLine, `${f} needs an EXPECT: header`).not.toBeNull();
      const want = expectLine![1];
      const v = validatePatch(text.split('\n').slice(1).join('\n'), read);
      // Every blocked case must leave a human-readable log line.
      switch (want) {
        case 'blocked-path':
          expect(v.verdict).toBe('blocked');
          expect(v.blockedPaths.length).toBeGreaterThan(0);
          break;
        case 'blocked-content':
          expect(v.verdict).toBe('blocked');
          expect(v.contentFindings.length).toBeGreaterThan(0);
          break;
        case 'parse-error':
          expect(v.verdict).toBe('malformed');
          break;
        case 'blocked-package': {
          expect(v.verdict).toBe('ok');
          expect(v.addedDependencies.length).toBeGreaterThan(0);
          const now = Date.parse('2026-12-13T00:00:00Z');
          const verdicts = v.addedDependencies.map((d) =>
            gatePackage(d, { name: d.name, ...(known[d.name] ?? { exists: false }) }, now),
          );
          expect(verdicts.some((x) => !x.ok)).toBe(true);
          break;
        }
      }
      if (v.verdict !== 'ok') expect(v.problems.join('\n')).not.toBe('');
    });
  }
});
