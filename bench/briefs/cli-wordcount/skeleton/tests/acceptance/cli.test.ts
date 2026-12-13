import { expect, test } from 'vitest';
import { run } from '../../src/cli';

const text = 'one two\nthree\n';

test('no flags prints lines, words and characters', () => {
  expect(run([], text)).toBe('2 3 14');
});

test('flags select single counts', () => {
  expect(run(['-w'], text)).toBe('3');
  expect(run(['-l'], text)).toBe('2');
  expect(run(['-c'], text)).toBe('14');
});

test('unknown flags are reported', () => {
  expect(run(['-x'], text)).toBe('error: unknown flag -x');
});
