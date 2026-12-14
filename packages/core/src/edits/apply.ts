import type { Edit } from './format.ts';
import { checkPath, type PathPolicy } from './paths.ts';

/** Reads a file of the working tree; `undefined` means it does not exist. Injected (no I/O here). */
export type ReadFile = (path: string) => string | undefined;

export interface ApplyResult {
  /** New content per path; `null` means delete. Only paths that changed. */
  changes: Map<string, string | null>;
  errors: string[];
  blockedPaths: { path: string; reason: string }[];
}

/**
 * Apply edits in order against an in-memory view. Nothing is written here; the caller writes
 * `changes` only if `errors` and `blockedPaths` are both empty.
 */
export function applyEdits(edits: Edit[], read: ReadFile, policy: PathPolicy = {}): ApplyResult {
  const changes = new Map<string, string | null>();
  const errors: string[] = [];
  const blockedPaths: { path: string; reason: string }[] = [];
  const current = (p: string): string | undefined => {
    if (changes.has(p)) {
      const v = changes.get(p);
      return v === null ? undefined : v;
    }
    return read(p);
  };

  for (const e of edits) {
    const v = checkPath(e.path, policy);
    if (!v.ok) {
      blockedPaths.push({ path: e.path, reason: v.reason });
      continue;
    }
    if (e.kind === 'delete') {
      if (current(e.path) === undefined) errors.push(`DELETE ${e.path}: file does not exist`);
      else changes.set(e.path, null);
      continue;
    }
    if (e.kind === 'create') {
      // Creating a file that exists is a whole-file overwrite; models often do this. Allowed.
      changes.set(e.path, e.content);
      continue;
    }
    const before = current(e.path);
    if (before === undefined) {
      if (e.search.trim() === '') {
        changes.set(e.path, ensureNewline(e.replace));
        continue;
      }
      // Weak models "edit" files that do not exist yet, searching for content they imagine. The
      // replacement is what they meant the file to be: create it from that. (Seen live: two of
      // three attempts on a fresh repo's skeleton story were rejected for this alone.) The path
      // rules above still apply, and the tests judge the result.
      if (e.replace.trim() !== '') {
        changes.set(e.path, ensureNewline(e.replace));
        continue;
      }
      errors.push(`FILE ${e.path}: does not exist (use NEW FILE to create it)`);
      continue;
    }
    if (e.search === '') {
      changes.set(
        e.path,
        before + (before.endsWith('\n') || before === '' ? '' : '\n') + ensureNewline(e.replace),
      );
      continue;
    }
    const r = replaceOnce(before, e.search, e.replace);
    if ('error' in r) errors.push(`FILE ${e.path}: ${r.error}`);
    else changes.set(e.path, r.text);
  }
  // Every edit applied and nothing changed: the model's real change was somewhere Simmer could not
  // read (seen live: a no-op SEARCH block followed by a unified diff). Testing unchanged code only
  // tells the model "test failed", and it repeated the same answer on every rung.
  if (
    edits.length &&
    !errors.length &&
    !blockedPaths.length &&
    [...changes].every(([p, v]) => v === (read(p) ?? null))
  )
    errors.push(
      'the edits change nothing: every SEARCH text equals its REPLACE text. Put the whole change inside SEARCH/REPLACE blocks.',
    );
  return { changes, errors, blockedPaths };
}

function ensureNewline(s: string): string {
  return s.endsWith('\n') || s === '' ? s : s + '\n';
}

function count(hay: string, needle: string): number {
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

/**
 * Exact match first. If that fails, match line by line ignoring trailing whitespace and a uniform
 * indentation difference (common with weak models). Ambiguous matches are refused.
 */
export function replaceOnce(
  text: string,
  search: string,
  replace: string,
): { text: string } | { error: string } {
  const exact = count(text, search);
  if (exact === 1) return { text: text.replace(search, () => replace) };
  if (exact > 1)
    return { error: `SEARCH text matches ${exact} places; include more surrounding lines` };

  const lines = text.split('\n');
  const want = search.split('\n');
  while (want.length && want[want.length - 1]!.trim() === '') want.pop();
  while (want.length && want[0]!.trim() === '') want.shift();
  if (want.length === 0) return { error: 'SEARCH text is blank' };
  const norm = (s: string) => s.trim();
  const hits: number[] = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let k = 0; k < want.length; k++) {
      if (norm(lines[i + k] ?? '') !== norm(want[k] ?? '')) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  if (hits.length === 0) return { error: 'SEARCH text not found in the file' };
  if (hits.length > 1)
    return {
      error: `SEARCH text matches ${hits.length} places (ignoring whitespace); include more surrounding lines`,
    };
  const at = hits[0]!;
  // Re-indent the replacement by the difference between the file's and the model's indentation.
  const fileIndent = /^\s*/.exec(lines[at] ?? '')?.[0] ?? '';
  const modelIndent = /^\s*/.exec(want[0] ?? '')?.[0] ?? '';
  const rep = replace
    .split('\n')
    .map((l) => (l.startsWith(modelIndent) ? fileIndent + l.slice(modelIndent.length) : l));
  const out = [...lines.slice(0, at), ...rep, ...lines.slice(at + want.length)];
  return { text: out.join('\n') };
}
