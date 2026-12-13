import { addedDependencies, type AddedDependency } from '../guards/packages.ts';
import { scanContent, type ContentFinding } from '../guards/patchContent.ts';
import { applyEdits, type ReadFile } from './apply.ts';
import { parseEdits } from './format.ts';
import type { PathPolicy } from './paths.ts';

export type PatchVerdict = 'ok' | 'malformed' | 'blocked';

export interface ValidatedPatch {
  verdict: PatchVerdict;
  changes: Map<string, string | null>;
  /** Human-readable reasons, safe to log and to feed back to the next attempt. */
  problems: string[];
  blockedPaths: { path: string; reason: string }[];
  contentFindings: ContentFinding[];
  /** New or changed dependencies; the caller must run each through `gatePackage`. */
  addedDependencies: AddedDependency[];
}

/**
 * Model text -> validated in-memory changes. Pure: reading the tree is injected. The publish job
 * writes `changes` only when the verdict is `ok` and every added dependency passes the gate.
 */
export function validatePatch(
  text: string,
  read: ReadFile,
  policy: PathPolicy = {},
): ValidatedPatch {
  const parsed = parseEdits(text);
  const empty = {
    changes: new Map<string, string | null>(),
    blockedPaths: [],
    contentFindings: [],
    addedDependencies: [],
  };
  if (parsed.errors.length > 0) return { verdict: 'malformed', problems: parsed.errors, ...empty };
  if (parsed.edits.length === 0)
    return { verdict: 'malformed', problems: ['the response contained no edit blocks'], ...empty };

  const applied = applyEdits(parsed.edits, read, policy);
  const contentFindings: ContentFinding[] = [];
  for (const [path, content] of applied.changes) {
    if (content !== null) contentFindings.push(...scanContent(path, content));
  }
  let addedDeps: AddedDependency[] = [];
  const pkgProblems: string[] = [];
  const pkg = applied.changes.get('package.json');
  if (pkg !== undefined && pkg !== null) {
    try {
      const before = read('package.json');
      addedDeps = addedDependencies(
        before ? (JSON.parse(before) as object) : null,
        JSON.parse(pkg) as object,
      );
    } catch {
      pkgProblems.push('package.json is not valid JSON after the edit');
    }
  }
  const problems = [
    ...applied.blockedPaths.map((b) => `blocked path ${b.path}: ${b.reason}`),
    ...contentFindings.map((f) => `blocked content in ${f.path}:${f.line}: ${f.rule}`),
    ...applied.errors,
    ...pkgProblems,
  ];
  const verdict: PatchVerdict =
    applied.blockedPaths.length > 0 || contentFindings.length > 0
      ? 'blocked'
      : applied.errors.length > 0 || pkgProblems.length > 0
        ? 'malformed'
        : 'ok';
  return {
    verdict,
    changes: applied.changes,
    problems,
    blockedPaths: applied.blockedPaths,
    contentFindings,
    addedDependencies: addedDeps,
  };
}
