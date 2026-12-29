import { addedDependencies, type AddedDependency, redirectedInstalls } from '../guards/packages.ts';
import { testGateProblems } from '../guards/testGate.ts';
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
  const addedDeps: AddedDependency[] = [];
  const pkgProblems: string[] = [];
  const redirects: string[] = [];
  // Every package.json, not only the root one: npm also installs what nested ones ask for when
  // they are linked as workspaces.
  for (const [path, pkg] of applied.changes) {
    if (pkg === null || !/(?:^|\/)package\.json$/i.test(path)) continue;
    try {
      const old = read(path);
      const before = old ? (JSON.parse(old) as object) : null;
      const after = JSON.parse(pkg) as object;
      if (!plainVersions(after)) {
        pkgProblems.push(`${path}: every dependency needs a name and a version in quotes`);
        continue;
      }
      addedDeps.push(...addedDependencies(before, after));
      redirects.push(
        ...redirectedInstalls(before, after).map(
          (f) => `${path}: "${f}" may not be changed (it can install packages past the gate)`,
        ),
      );
    } catch {
      pkgProblems.push(`${path} is not valid JSON after the edit`);
    }
  }
  const gateProblems = testGateProblems(applied.changes, read);
  const problems = [
    ...applied.blockedPaths.map((b) => `blocked path ${b.path}: ${b.reason}`),
    ...contentFindings.map((f) => `blocked content in ${f.path}:${f.line}: ${f.rule}`),
    ...redirects,
    ...applied.errors,
    ...pkgProblems,
    ...gateProblems,
  ];
  const verdict: PatchVerdict =
    applied.blockedPaths.length > 0 || contentFindings.length > 0 || redirects.length > 0
      ? 'blocked'
      : applied.errors.length > 0 || pkgProblems.length > 0 || gateProblems.length > 0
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

/** Every dependency field is a map of names to strings (models have written numbers and lists). */
function plainVersions(pkg: unknown): boolean {
  const plain = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!plain(pkg)) return false;
  return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].every(
    (f) => {
      const deps = (pkg as Record<string, unknown>)[f];
      return (
        deps === undefined ||
        (plain(deps) && Object.values(deps as object).every((v) => typeof v === 'string'))
      );
    },
  );
}
