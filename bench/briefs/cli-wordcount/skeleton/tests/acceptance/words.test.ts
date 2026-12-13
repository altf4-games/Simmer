import { expect, test } from 'vitest';
import { countWords } from '../../src/count';

test('counts words separated by any whitespace', () => {
  expect(countWords('one two  three')).toBe(3);
  expect(countWords('  leading and trailing  ')).toBe(3);
  expect(countWords('tabs\tand\nnewlines')).toBe(3);
});

test('empty and blank text have no words', () => {
  expect(countWords('')).toBe(0);
  expect(countWords(' \n\t ')).toBe(0);
});
