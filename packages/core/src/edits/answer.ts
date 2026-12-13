/**
 * Why an answer with no usable edit blocks failed, in words the next attempt can act on. Seen in
 * live runs on free models: empty answers (the output budget went on hidden reasoning), and
 * answers that loop on "let me read the other files" because the model thinks it has tools.
 */
export function answerProblem(
  text: string | null,
  outputTokens: number | null,
  maxOutput: number | null,
): string | null {
  const t = (text ?? '').trim();
  if (!t) {
    return outputTokens !== null && maxOutput !== null && outputTokens >= maxOutput * 0.95
      ? 'the answer was empty: the whole output budget was used up, probably by reasoning. Think briefly and answer with edit blocks.'
      : 'the answer was empty. Answer with edit blocks.';
  }
  const lines = t
    .split(/\n+|(?<=[.!?])\s+/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length >= 20);
  const counts = new Map<string, number>();
  for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
  const repeated = [...counts.values()].some((n) => n >= 3);
  const wantsTools =
    /\blet me (read|look|check|see|open|run|inspect)\b|\bi need to (read|see|look at|check)\b/i.test(
      t,
    );
  if (repeated || wantsTools) {
    return `the answer ${repeated ? 'repeated itself' : 'asked to read more files'}, but there are no tools: everything available is in the prompt. Answer with edit blocks now.`;
  }
  return null;
}
