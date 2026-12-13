import { redactKeys } from '../guards/keyScanner.ts';

/**
 * A model may answer `PARK: <reason>` instead of edit blocks when a story cannot be done as its
 * tests describe. Giving models a sanctioned way out cut test-gaming sharply in ImpossibleBench
 * (arXiv 2510.20270: GPT-5 54% -> 9%). Recognised only as the whole answer.
 */
export function parkRequest(text: string): string | null {
  const t = text.trim();
  if (/^(FILE|NEW FILE|DELETE FILE):/m.test(t)) return null;
  const m = /^park:\s*([\s\S]+)$/i.exec(t);
  if (!m) return null;
  const reason = m[1]!.replace(/\s+/g, ' ').trim();
  if (!reason) return null;
  return redactKeys(reason).slice(0, 300);
}
