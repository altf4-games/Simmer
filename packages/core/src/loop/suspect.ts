import type { Attempt } from '../stories.ts';

/**
 * The assertion line of a test failure with the noise taken out (temp directories, stack frames),
 * so two runs of the same wrong expectation compare equal. Null when the failure is not an
 * assertion: a crash or an import error says the code is broken, not the test.
 */
export function failureSignature(excerpt: string | null): string | null {
  if (!excerpt) return null;
  const line = excerpt
    .split('\n')
    .map((l) => l.trim())
    .find((l) =>
      /^AssertionError:|^Expected:|\bexpected\b.*\bto (?:be|equal|deeply equal|match|contain|include|have)/.test(
        l,
      ),
    );
  if (!line) return null;
  return line
    .replace(/^AssertionError:\s*/, '')
    .replace(/\s*\/\/ Object\.is equality$/, '')
    .replace(
      /(?:\/(?:tmp|var\/folders|private\/var)\/[^\s'"`]*?\/)(?=[^/\s'"`]+(?:['"`\s]|$))/g,
      '<tmp>/',
    )
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

export interface SuspectTest {
  test: string;
  assertion: string;
  models: number;
}

/**
 * Different models failing the same frozen test with the same assertion usually means they agree
 * on the behaviour and the test expects something else. Seen in the first real run: the test passed
 * a full path and expected the bare file name. Only a person can fix a frozen test, so say so.
 */
export function suspectTest(attempts: Attempt[]): SuspectTest | null {
  const seen = new Map<string, { test: string; assertion: string; models: Set<string> }>();
  for (const a of attempts) {
    if (a.result !== 'fail' || a.tests_failed.length !== 1) continue;
    const sig = failureSignature(a.failure_excerpt);
    if (!sig) continue;
    const test = a.tests_failed[0]!;
    const key = `${test}\n${sig}`;
    const e = seen.get(key) ?? { test, assertion: sig, models: new Set<string>() };
    e.models.add(a.model);
    seen.set(key, e);
  }
  let best: SuspectTest | null = null;
  for (const e of seen.values()) {
    if (e.models.size >= 2 && (!best || e.models.size > best.models))
      best = { test: e.test, assertion: e.assertion, models: e.models.size };
  }
  return best;
}
