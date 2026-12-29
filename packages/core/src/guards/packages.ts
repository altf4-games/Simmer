/**
 * Dependency gate (slopsquatting defence, CLAUDE.md §11). Models hallucinate package names and
 * attackers register them. A new package must exist, be old and popular enough (or allowlisted),
 * carry an acceptable licence, and use a plain registry version range. Anything else parks the
 * story with a reason; nothing unknown is ever auto-installed.
 */

export interface AddedDependency {
  name: string;
  range: string;
  field: 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';
}

export interface PackageMeta {
  name: string;
  exists: boolean;
  /** ISO time the package was first published. */
  created?: string | null;
  weeklyDownloads?: number | null;
  license?: string | null;
  deprecated?: boolean;
  /** True if the resolved version declares preinstall/install/postinstall scripts. */
  hasInstallScripts?: boolean;
}

export interface GatePolicy {
  minAgeDays: number;
  minWeeklyDownloads: number;
  /** Always allowed (still must exist). */
  allow: string[];
  /** Always refused. */
  deny: string[];
}

export const DEFAULT_GATE: GatePolicy = {
  minAgeDays: 90,
  minWeeklyDownloads: 5_000,
  allow: [],
  deny: [],
};

/** Copyleft licences blocked by default so generated projects keep the user's licence choice open. */
const BLOCKED_LICENSES =
  /\b(?:(?:A?GPL|LGPL|SSPL|EUPL|OSL|CC-BY-NC)(?:\b|v?\d)|GNU (?:Affero |Lesser |Library )?(?:General )?Public|UNLICENSED\b)/i;

const FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

type PkgJson = Partial<Record<(typeof FIELDS)[number], Record<string, string>>>;

export function addedDependencies(before: PkgJson | null, after: PkgJson): AddedDependency[] {
  const out: AddedDependency[] = [];
  for (const field of FIELDS) {
    const old = before?.[field] ?? {};
    for (const [name, range] of Object.entries(after[field] ?? {})) {
      if (!(name in old) || old[name] !== range) out.push({ name, range, field });
    }
  }
  return out;
}

/**
 * package.json fields that make npm install something the gate never sees: a different package
 * under a checked name, or the dependencies of nested workspaces. The model may not touch them.
 */
const REDIRECT_FIELDS = ['overrides', 'resolutions', 'workspaces', 'pnpm'] as const;

export function redirectedInstalls(before: object | null, after: object): string[] {
  const at = (o: object | null, f: string) =>
    JSON.stringify((o as Record<string, unknown> | null)?.[f] ?? null);
  return REDIRECT_FIELDS.filter((f) => at(before, f) !== at(after, f));
}

const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** Only plain semver ranges from the registry: no git, URL, file, link, workspace or alias specs. */
export function checkRange(range: string): string | null {
  if (
    /^(?:git|git\+\w+|https?|file|link|workspace|npm|portal|patch|github):/i.test(range) ||
    range.includes('/')
  ) {
    return `version "${range}" is not a plain registry range (git, URL, file and alias specs are refused)`;
  }
  if (!/^[\s\d.xX*^~<>=|-]+(?:[-+][0-9A-Za-z.-]+)?$/.test(range) && range !== 'latest') {
    return `version "${range}" is not a semver range`;
  }
  if (range === 'latest' || /^[\s*xX]*$/.test(range))
    return `version "${range}" is unpinned; use a caret range`;
  return null;
}

export type GateVerdict = { ok: true } | { ok: false; reason: string };

export function gatePackage(
  dep: AddedDependency,
  meta: PackageMeta,
  now: number,
  policy: GatePolicy = DEFAULT_GATE,
): GateVerdict {
  if (!NAME.test(dep.name))
    return { ok: false, reason: `"${dep.name}" is not a valid npm package name` };
  if (policy.deny.includes(dep.name))
    return { ok: false, reason: `${dep.name} is on the deny list` };
  const range = checkRange(dep.range);
  if (range) return { ok: false, reason: range };
  if (!meta.exists)
    return { ok: false, reason: `${dep.name} does not exist on npm (likely a hallucinated name)` };
  if (meta.deprecated) return { ok: false, reason: `${dep.name} is deprecated` };
  if (!meta.license?.trim())
    return {
      ok: false,
      reason: `${dep.name} lists no licence, so nobody may assume they can use it`,
    };
  if (BLOCKED_LICENSES.test(meta.license)) {
    return {
      ok: false,
      reason: `${dep.name} is ${meta.license}; copyleft licences are blocked by default`,
    };
  }
  if (meta.hasInstallScripts) {
    // Installs use --ignore-scripts anyway; a package that needs scripts may not work.
    return { ok: false, reason: `${dep.name} declares install scripts, which Simmer never runs` };
  }
  if (policy.allow.includes(dep.name)) return { ok: true };
  if (meta.created) {
    const ageDays = (now - Date.parse(meta.created)) / 86_400_000;
    if (ageDays < policy.minAgeDays) {
      return {
        ok: false,
        reason: `${dep.name} was first published ${Math.floor(ageDays)} days ago (minimum ${policy.minAgeDays})`,
      };
    }
  } else {
    return { ok: false, reason: `${dep.name}: publish date unknown` };
  }
  if ((meta.weeklyDownloads ?? 0) < policy.minWeeklyDownloads) {
    return {
      ok: false,
      reason: `${dep.name} has ${meta.weeklyDownloads ?? 0} weekly downloads (minimum ${policy.minWeeklyDownloads})`,
    };
  }
  return { ok: true };
}
