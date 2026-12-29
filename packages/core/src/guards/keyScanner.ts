/**
 * Finds key-shaped strings in logs, artifacts, patches and commits. A hit fails the run.
 *
 * Three detectors:
 *  1. Known key formats (provider prefixes), including truncated forms (prefix + 12 chars).
 *  2. Exact known secret values (the run's own keys) and their base64, base64url and hex forms,
 *     plus any 16-character window of them (truncation).
 *  3. Base64 blobs are decoded and re-scanned with detector 1.
 *
 * False positives are cheaper than a leak: callers may allowlist exact fixture strings only.
 */

export interface KeyFinding {
  detector: 'pattern' | 'known_value' | 'base64_pattern';
  kind: string;
  /** Index into the scanned text. */
  index: number;
  /** Redacted preview, safe to print: first 4 characters then asterisks. */
  preview: string;
}

interface Pattern {
  kind: string;
  re: RegExp;
}

// Patterns require enough characters after the prefix to avoid matching prose like "sk-" alone.
const PATTERNS: Pattern[] = [
  { kind: 'anthropic', re: /sk-ant-[A-Za-z0-9_-]{12,}/g },
  { kind: 'openrouter', re: /sk-or-v1-[A-Za-z0-9]{12,}/g },
  { kind: 'openai', re: /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { kind: 'groq', re: /gsk_[A-Za-z0-9]{12,}/g },
  { kind: 'google', re: /AIza[0-9A-Za-z_-]{20,}/g },
  { kind: 'github', re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g },
  { kind: 'github_fine_grained', re: /github_pat_[A-Za-z0-9_]{20,}/g },
  { kind: 'stripe_live', re: /(?:sk|rk)_live_[A-Za-z0-9]{10,}/g },
  { kind: 'stripe_test', re: /(?:sk|rk)_test_[A-Za-z0-9]{10,}/g },
  { kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'slack', re: /xox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'private_key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g },
  { kind: 'claude_oauth', re: /sk-ant-oat[0-9]{2}-[A-Za-z0-9_-]{12,}/g },
  { kind: 'cloudflare_token', re: /\bcf[a-z]?_[A-Za-z0-9_-]{30,}\b/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
];

function redact(s: string): string {
  return s.slice(0, 4) + '*'.repeat(Math.min(8, Math.max(0, s.length - 4)));
}

function scanPatterns(
  text: string,
  offset: number,
  detector: KeyFinding['detector'],
): KeyFinding[] {
  const out: KeyFinding[] = [];
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      out.push({ detector, kind, index: offset + (m.index ?? 0), preview: redact(m[0]) });
    }
  }
  return out;
}

function toBase64(s: string): string {
  // btoa needs latin1; keys are ASCII.
  return btoa(s);
}

function variants(secret: string): string[] {
  const b64 = toBase64(secret);
  const b64url = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hex = Array.from(secret, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return [secret, b64.replace(/=+$/, ''), b64url, hex];
}

const WINDOW = 16;

export interface ScanOptions {
  /** Exact secret values to look for (the run's own keys). Values shorter than 8 are ignored. */
  knownSecrets?: string[];
  /** Exact matched strings that are known-safe fixtures (e.g. documented fake keys). */
  allow?: string[];
}

export function scanForKeys(text: string, opts: ScanOptions = {}): KeyFinding[] {
  const allow = new Set(opts.allow ?? []);
  const findings: KeyFinding[] = scanPatterns(text, 0, 'pattern');

  // Known values, their encodings, and truncated windows of each.
  for (const secret of opts.knownSecrets ?? []) {
    if (secret.length < 8) continue;
    const seen = new Set<number>();
    for (const v of variants(secret)) {
      const windows = v.length <= WINDOW ? [v] : slidingWindows(v, WINDOW);
      for (const w of windows) {
        let i = text.indexOf(w);
        while (i !== -1) {
          if (!seen.has(i)) {
            seen.add(i);
            findings.push({
              detector: 'known_value',
              kind: 'run_secret',
              index: i,
              preview: redact(w),
            });
          }
          i = text.indexOf(w, i + 1);
        }
      }
    }
  }

  // Decode base64 blobs and rescan.
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
    const decoded = tryDecodeBase64(m[0]);
    if (decoded) findings.push(...scanPatterns(decoded, m.index ?? 0, 'base64_pattern'));
  }

  return dedupe(findings).filter((f) => !isAllowed(text, f, allow));
}

function slidingWindows(s: string, n: number): string[] {
  // Every n-length window would be O(len) strings; stepping by n/2 still catches any
  // contiguous excerpt of length >= 1.5n.
  const out: string[] = [];
  const step = Math.max(1, Math.floor(n / 2));
  for (let i = 0; i + n <= s.length; i += step) out.push(s.slice(i, i + n));
  out.push(s.slice(s.length - n));
  return out;
}

function tryDecodeBase64(s: string): string | null {
  try {
    const norm = s.replace(/-/g, '+').replace(/_/g, '/');
    const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const bin = atob(padded);
    // Only keep mostly-printable decodes; random base64 decodes to binary noise.
    let printable = 0;
    for (let i = 0; i < bin.length; i++) {
      const c = bin.charCodeAt(i);
      if (c >= 32 && c < 127) printable++;
    }
    return printable / Math.max(1, bin.length) > 0.9 ? bin : null;
  } catch {
    return null;
  }
}

function dedupe(fs: KeyFinding[]): KeyFinding[] {
  const key = (f: KeyFinding) => `${f.detector}:${f.kind}:${f.index}`;
  const m = new Map<string, KeyFinding>();
  for (const f of fs) if (!m.has(key(f))) m.set(key(f), f);
  // Overlapping provider patterns (e.g. sk-ant- also matches the generic sk- pattern): keep the
  // most specific kind per index.
  const byIndex = new Map<number, KeyFinding>();
  for (const f of m.values()) {
    const prev = byIndex.get(f.index);
    if (!prev || specificity(f.kind) > specificity(prev.kind)) byIndex.set(f.index, f);
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

// Kinds whose pattern is a strict refinement of another pattern win at the same index.
const SPECIFIC: Record<string, number> = {
  claude_oauth: 3,
  anthropic: 2,
  openrouter: 2,
  openai: 0,
};
function specificity(kind: string): number {
  return SPECIFIC[kind] ?? 1;
}

function isAllowed(text: string, f: KeyFinding, allow: Set<string>): boolean {
  if (allow.size === 0) return false;
  for (const a of allow) {
    if (text.startsWith(a, f.index)) return true;
  }
  return false;
}

/** Replace every finding with a redaction marker. For logs that must be kept, not for gating. */
export function redactKeys(text: string, opts: ScanOptions = {}): string {
  let out = text;
  for (const secret of opts.knownSecrets ?? []) {
    if (secret.length >= 8) for (const v of variants(secret)) out = out.split(v).join('<REDACTED>');
  }
  for (const { re } of PATTERNS) out = out.replace(re, '<REDACTED>');
  return out;
}
