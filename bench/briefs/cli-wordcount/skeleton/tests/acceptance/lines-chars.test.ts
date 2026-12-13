import { expect, test } from 'vitest';
import { countChars, countLines } from '../../src/count';

test('lines are newline characters, like wc -l', () => {
  expect(countLines('a\nb\n')).toBe(2);
  expect(countLines('no newline')).toBe(0);
});

test('characters are Unicode code points', () => {
  expect(countChars('héllo')).toBe(5);
  expect(countChars('नमस्ते')).toBe(6);
  expect(countChars('🙂')).toBe(1);
});
