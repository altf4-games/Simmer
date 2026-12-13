import { describe, expect, it } from 'vitest';
import { applyEdits, editsFromSnapshots, parseEdits, validatePatch } from '../src/index.ts';

const before = new Map([
  ['src/a.ts', 'export const a = 1;\nexport const keep = true;\n'],
  ['src/gone.ts', 'old\n'],
  ['src/empty.ts', ''],
  ['README.md', '# x\n'],
]);
const after = new Map([
  ['src/a.ts', 'export const a = 2;\nexport const keep = true;\n'],
  ['src/new.ts', 'export const n = 3;\n'],
  ['src/empty.ts', 'now has text\n'],
  ['README.md', '# x\n'],
]);

describe('editsFromSnapshots', () => {
  it('round-trips through the standard parser and applier', () => {
    const r = editsFromSnapshots(before, after);
    expect(r.created).toEqual(['src/new.ts']);
    expect(r.deleted).toEqual(['src/gone.ts']);
    expect(r.changed.sort()).toEqual(['src/a.ts', 'src/empty.ts']);
    const parsed = parseEdits(r.text);
    expect(parsed.errors).toEqual([]);
    const applied = applyEdits(parsed.edits, (p) => before.get(p));
    expect(applied.errors).toEqual([]);
    expect(applied.changes.get('src/a.ts')).toBe(after.get('src/a.ts'));
    expect(applied.changes.get('src/new.ts')).toBe(after.get('src/new.ts'));
    expect(applied.changes.get('src/empty.ts')).toBe(after.get('src/empty.ts'));
    expect(applied.changes.get('src/gone.ts')).toBeNull();
    expect(applied.changes.has('README.md')).toBe(false);
  });

  it('produces nothing when nothing changed', () => {
    expect(editsFromSnapshots(before, new Map(before)).text).toBe('');
  });

  it('still goes through the path allowlist: a write to .github is blocked', () => {
    const r = editsFromSnapshots(new Map(), new Map([['.github/workflows/x.yml', 'on: push\n']]));
    expect(validatePatch(r.text, () => undefined).verdict).toBe('blocked');
  });

  it('refuses files that contain the edit markers instead of mangling them', () => {
    const r = editsFromSnapshots(new Map(), new Map([['src/conflict.ts', 'a\n=======\nb\n']]));
    expect(r.unrepresentable).toEqual(['src/conflict.ts']);
    expect(r.text).toBe('');
  });
});
