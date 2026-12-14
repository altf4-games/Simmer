import { describe, expect, it } from 'vitest';
import { lintAcceptanceTest } from '../src/guards/testQuality.ts';
import { addRunnableStory, RUNNABLE_TEST } from '../src/loop/runnable.ts';
import { story } from './fixtures.ts';

const ui = () =>
  new Map([
    ['tests/acceptance/s01.game.test.ts', "import { Game } from '../../src/game';"],
    [
      'tests/acceptance/s02.ui.test.tsx',
      "import { render } from '@testing-library/react';\nrender(<App />);",
    ],
  ]);

describe('the open-in-a-browser story', () => {
  it('is added after the UI stories when nothing serves the app (the live cookie clicker)', () => {
    const stories = [
      story('S01', { acceptance: ['tests/acceptance/s01.game.test.ts'] }),
      story('S02', { acceptance: ['tests/acceptance/s02.ui.test.tsx'], depends_on: ['S01'] }),
    ];
    const tests = ui();
    const s = addRunnableStory(stories, tests);
    expect(s?.id).toBe('S03');
    expect(s?.depends_on).toEqual(['S02']);
    expect(stories).toHaveLength(3);
    expect(tests.has(RUNNABLE_TEST)).toBe(true);
  });

  it('writes a test that passes its own lint', () => {
    const tests = ui();
    addRunnableStory([story('S01', { acceptance: ['tests/acceptance/s02.ui.test.tsx'] })], tests);
    const l = lintAcceptanceTest(RUNNABLE_TEST, tests.get(RUNNABLE_TEST)!);
    expect(l.problems).toEqual([]);
  });

  it('is not added for a CLI, or when a story already covers index.html', () => {
    const cli = new Map([['tests/acceptance/s01.test.ts', "import { run } from '../../src/cli';"]]);
    expect(addRunnableStory([story('S01')], cli)).toBeNull();
    const covered = ui();
    covered.set('tests/acceptance/s03.page.test.ts', "readFileSync('index.html', 'utf8')");
    expect(addRunnableStory([story('S01')], covered)).toBeNull();
  });
});
