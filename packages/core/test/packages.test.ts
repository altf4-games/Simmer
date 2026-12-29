import { describe, expect, it } from 'vitest';
import { addedDependencies, checkRange, gatePackage } from '../src/guards/packages.ts';

const now = Date.parse('2026-12-13T00:00:00Z');
const dep = (name: string, range = '^1.0.0') => ({ name, range, field: 'dependencies' as const });
const good = {
  name: 'x',
  exists: true,
  created: '2020-01-01T00:00:00Z',
  weeklyDownloads: 100_000,
  license: 'MIT',
};

describe('package gate', () => {
  it('accepts an old, popular, MIT package', () =>
    expect(gatePackage(dep('hono'), good, now)).toEqual({ ok: true }));
  it('refuses a nonexistent (hallucinated) package', () =>
    expect(gatePackage(dep('fake'), { name: 'fake', exists: false }, now)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/does not exist/),
    }));
  it('refuses a brand-new package', () =>
    expect(
      gatePackage(dep('new'), { ...good, created: '2026-12-01T00:00:00Z' }, now),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/days ago/) }));
  it('refuses an unpopular package unless allowlisted', () => {
    const meta = { ...good, weeklyDownloads: 10 };
    expect(gatePackage(dep('tiny'), meta, now).ok).toBe(false);
    expect(
      gatePackage(dep('tiny'), meta, now, {
        minAgeDays: 90,
        minWeeklyDownloads: 5000,
        allow: ['tiny'],
        deny: [],
      }).ok,
    ).toBe(true);
  });
  it('refuses GPL and AGPL', () => {
    expect(gatePackage(dep('g'), { ...good, license: 'GPL-3.0' }, now).ok).toBe(false);
    expect(gatePackage(dep('g'), { ...good, license: 'AGPL-3.0-only' }, now).ok).toBe(false);
  });
  it('refuses install scripts and deprecated packages', () => {
    expect(gatePackage(dep('s'), { ...good, hasInstallScripts: true }, now).ok).toBe(false);
    expect(gatePackage(dep('d'), { ...good, deprecated: true }, now).ok).toBe(false);
  });
  it('ranges', () => {
    expect(checkRange('^1.2.3')).toBeNull();
    expect(checkRange('~0.4')).toBeNull();
    expect(checkRange('>=1 <2')).toBeNull();
    expect(checkRange('git+https://x/y.git')).not.toBeNull();
    expect(checkRange('file:../x')).not.toBeNull();
    expect(checkRange('npm:other@1')).not.toBeNull();
    expect(checkRange('latest')).not.toBeNull();
    expect(checkRange('*')).not.toBeNull();
  });
  it('detects added and changed dependencies', () => {
    expect(
      addedDependencies(
        { dependencies: { a: '^1' } },
        { dependencies: { a: '^2', b: '^1' }, devDependencies: { c: '^1' } },
      ),
    ).toEqual([
      { name: 'a', range: '^2', field: 'dependencies' },
      { name: 'b', range: '^1', field: 'dependencies' },
      { name: 'c', range: '^1', field: 'devDependencies' },
    ]);
  });
});

describe('licences', () => {
  it('refuses copyleft names written out, and packages that state no licence', () => {
    const l = (license: string | null) => gatePackage(dep('g'), { ...good, license }, now).ok;
    expect(l('GNU General Public License v3')).toBe(false);
    expect(l('UNLICENSED')).toBe(false);
    expect(l(null)).toBe(false);
    expect(l('Apache-2.0')).toBe(true);
    expect(l('Unlicense')).toBe(true);
  });
});
