import { describe, expect, it } from 'vitest';
import { answerProblem } from '../src/edits/answer.ts';

describe('answer shape feedback', () => {
  it('explains an empty answer that used the whole budget', () => {
    expect(answerProblem('', 3200, 3200)).toMatch(/output budget was used up/);
    expect(answerProblem(null, 10, 3200)).toBe('the answer was empty. Answer with edit blocks.');
  });

  it('spots a model that thinks it has tools (seen live on qwen3.8-27b)', () => {
    const loop =
      'Looking at the tests.\n\nLet me check the other test files to make sure.\n\n' +
      'I need to read the other test files to understand the full contract. Let me look at them.\n\n'.repeat(
        5,
      );
    expect(answerProblem(loop, 686, 3200)).toMatch(/repeated itself.*no tools/);
    expect(answerProblem('Let me read src/cli.ts first.', 20, 3200)).toMatch(
      /asked to read more files/,
    );
  });

  it('leaves ordinary prose alone', () => {
    expect(answerProblem('Here is the change for the counting logic.', 30, 3200)).toBeNull();
  });
});
