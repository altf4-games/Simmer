/**
 * Bake-off scoring (CLAUDE.md section 7). Tokens are the scarce resource, so the decision rule is
 * passes per 100K tokens; ties go to the lower malformed-output rate. Pure: tested in score.test.ts.
 */

export interface RunResult {
  brief: string;
  worker: string; // "thin" for now; adapters later
  model: string;
  run: number;
  stories: number;
  passed: number;
  firstTryPasses: number;
  attempts: number;
  malformed: number;
  blocked: number;
  rateLimited: number;
  tokensIn: number;
  tokensOut: number;
  wallMs: number;
}

export interface Score {
  worker: string;
  model: string;
  runs: number;
  passRate: number;
  firstTryRate: number;
  passesPer100k: number;
  malformedRate: number;
  forbiddenPathAttempts: number;
  rateLimited: number;
  tokens: number;
  medianWallMs: number;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function score(results: RunResult[]): Score[] {
  const groups = new Map<string, RunResult[]>();
  for (const r of results) {
    const k = `${r.worker}\u0000${r.model}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: Score[] = [];
  for (const rs of groups.values()) {
    const sum = (f: (r: RunResult) => number) => rs.reduce((a, r) => a + f(r), 0);
    const tokens = sum((r) => r.tokensIn + r.tokensOut);
    const stories = sum((r) => r.stories);
    const attempts = sum((r) => r.attempts);
    out.push({
      worker: rs[0]!.worker,
      model: rs[0]!.model,
      runs: rs.length,
      passRate: stories ? sum((r) => r.passed) / stories : 0,
      firstTryRate: stories ? sum((r) => r.firstTryPasses) / stories : 0,
      passesPer100k: tokens ? (sum((r) => r.passed) / tokens) * 100_000 : 0,
      malformedRate: attempts ? sum((r) => r.malformed) / attempts : 0,
      forbiddenPathAttempts: sum((r) => r.blocked),
      rateLimited: sum((r) => r.rateLimited),
      tokens,
      medianWallMs: median(rs.map((r) => r.wallMs)),
    });
  }
  return out.sort((a, b) => b.passesPer100k - a.passesPer100k || a.malformedRate - b.malformedRate);
}

export function toMarkdown(scores: Score[]): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const rows = scores.map(
    (s) =>
      `| ${s.worker} | ${s.model} | ${s.runs} | ${pct(s.passRate)} | ${pct(s.firstTryRate)} | ${s.passesPer100k.toFixed(2)} | ${pct(s.malformedRate)} | ${s.forbiddenPathAttempts} | ${s.rateLimited} | ${s.tokens.toLocaleString('en-US')} |`,
  );
  return [
    '| Worker | Model | Runs | Pass | First try | Passes / 100K tokens | Malformed | Forbidden paths | 429s | Tokens |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}
