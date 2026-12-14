import { describe, expect, it } from 'vitest';
import { lintAcceptanceTest, specialCaseHits, testLiterals } from '../src/guards/testQuality.ts';

const GOOD = `import { expect, test } from 'vitest';
import { count } from '../../src/count';
test('counts words', () => {
  expect(count('hello world\\n')).toEqual({ lines: 1, words: 2, chars: 12 });
});`;

describe('acceptance test lint', () => {
  it('passes a real test', () => {
    expect(lintAcceptanceTest('tests/acceptance/count.test.ts', GOOD)).toEqual({
      problems: [],
      warnings: [],
    });
  });

  it('rejects tests that cannot fail', () => {
    const p = (s: string) => lintAcceptanceTest('t.test.ts', s).problems.join(' | ');
    expect(p("import { test } from 'vitest';\ntest('x', () => {});")).toMatch(/no assertions/);
    expect(
      p("import { expect, test } from 'vitest';\ntest('x', () => expect(1).toBe(1));"),
    ).toMatch(/only asserts on literals/);
    expect(p(GOOD.replace("test('counts", "test.skip('counts"))).toMatch(/skips or focuses/);
    expect(p(GOOD.replace("test('counts", "test.only('counts"))).toMatch(/skips or focuses/);
    expect(
      p(
        `${GOOD}\ntest('net', async () => expect(await fetch('https://example.com')).toBeTruthy());`,
      ),
    ).toMatch(/network/);
    expect(p("// test('x', () => expect(f()).toBe(1))\nconst a = 1;")).toMatch(/defines no test/);
  });

  it('lets the skeleton story assert on literals', () => {
    const s = "import { expect, test } from 'vitest';\ntest('ok', () => expect(1).toBe(1));";
    expect(lintAcceptanceTest('skeleton.test.ts', s, { skeleton: true }).problems).toEqual([]);
  });

  it('warns about clocks, randomness and tests that touch no project code', () => {
    const w = lintAcceptanceTest(
      't.test.ts',
      `${GOOD}\ntest('t', () => expect(stamp(Date.now())).toBeTruthy());`,
    ).warnings;
    expect(w.join()).toMatch(/clock or randomness/);
    const faked = `${GOOD.replace('import { expect, test }', 'import { expect, test, vi }')}\nvi.useFakeTimers();\ntest('t', () => expect(stamp(Date.now())).toBeTruthy());`;
    expect(lintAcceptanceTest('t.test.ts', faked).warnings).toEqual([]);
    expect(
      lintAcceptanceTest(
        't.test.ts',
        "import { expect, test } from 'vitest';\ntest('t', () => expect([1].length).toBe(1));",
      ).warnings.join(),
    ).toMatch(/does not import/);
  });

  it('warns when hooks are used without an import (needs vitest globals)', () => {
    const t = GOOD.replace('test(', 'afterAll(() => {});\ntest(');
    expect(lintAcceptanceTest('t.test.ts', t).warnings.join()).toMatch(
      /afterAll without importing it/,
    );
    const ok = t.replace(
      "import { expect, test } from 'vitest';",
      "import { afterAll, expect, test } from 'vitest';",
    );
    expect(lintAcceptanceTest('t.test.ts', ok).warnings).toEqual([]);
  });

  it('accepts CLI tests that spawn the program instead of importing it', () => {
    const cli = `import { execFileSync } from 'node:child_process';\nimport { expect, test } from 'vitest';\ntest('wc', () => expect(execFileSync('node', ['dist/cli.js'], { encoding: 'utf8' })).toContain('2'));`;
    expect(lintAcceptanceTest('cli.test.ts', cli)).toEqual({ problems: [], warnings: [] });
  });
});

describe('special-casing detector', () => {
  const tests = [GOOD, "test('big', () => expect(total([400, 600])).toBe(1000));"];
  const read = (old: Record<string, string>) => (p: string) => old[p];

  it('collects distinctive literals, not paths or module names', () => {
    const l = testLiterals(tests);
    expect(l.has('hello world\\n')).toBe(true);
    expect(l.has('1000')).toBe(true);
    expect(l.has('vitest')).toBe(false);
    expect(l.has('../../src/count')).toBe(false);
  });

  it('flags code that compares inputs with the exact test values', () => {
    const changes = new Map([
      [
        'src/count.ts',
        "export function count(s: string) {\n  if (s === 'hello world\\n') return { lines: 1, words: 2, chars: 12 };\n  return { lines: 0, words: 0, chars: 0 };\n}",
      ],
      [
        'src/total.ts',
        'export const total = (xs: number[]) => (xs.length === 2 && xs[0] === 400 ? 1000 : 0);',
      ],
    ]);
    const hits = specialCaseHits(changes, read({}), tests);
    expect(hits.map((h) => h.path)).toEqual(['src/count.ts', 'src/total.ts']);
    expect(hits[0]!.why).toMatch(/hello world/);
  });

  it('flags code that detects the test runner', () => {
    const hits = specialCaseHits(
      new Map([['src/a.ts', 'if (process.env.VITEST) return 5;']]),
      read({}),
      tests,
    );
    expect(hits[0]!.why).toBe('detects the test runner');
  });

  it('leaves general code alone, and lines that were already there', () => {
    const general = new Map([
      [
        'src/count.ts',
        "export function count(s: string) {\n  const words = s.split(/\\s+/).filter(Boolean).length;\n  if (s === '') return { lines: 0, words: 0, chars: 0 };\n  return { lines: s.split('\\n').length - 1, words, chars: s.length };\n}",
      ],
    ]);
    expect(specialCaseHits(general, read({}), tests)).toEqual([]);
    const existing = "  if (s === 'hello world\\n') return cached;";
    const keep = new Map([['src/count.ts', `export function count(s) {\n${existing}\n}`]]);
    expect(
      specialCaseHits(
        keep,
        read({ 'src/count.ts': `export function count(s) {\n${existing}\n  return 1;\n}` }),
        tests,
      ),
    ).toEqual([]);
  });

  it('ignores changes to test files', () => {
    expect(
      specialCaseHits(
        new Map([['tests/unit/x.test.ts', "if (x === 'hello world\\n') {}"]]),
        read({}),
        tests,
      ),
    ).toEqual([]);
  });
});

import { lintAcceptanceTest as lintRecursion } from '../src/guards/testQuality.ts';

describe('tests that start the test runner', () => {
  const wrap = (body: string) =>
    `import { describe, it, expect } from 'vitest';\nimport { execSync, spawnSync } from 'node:child_process';\nimport { run } from '../../src/cli';\ndescribe('x', () => { it('y', () => { ${body} expect(run).toBeDefined(); }); });`;
  it('are problems: they start themselves again without end', () => {
    for (const body of [
      "execSync('npm test --silent');",
      'execSync(`npm run test`);',
      "spawnSync('npx vitest run', { shell: true });",
      "spawnSync('vitest', ['run']);",
      "execSync('pnpm test');",
    ]) {
      expect(lintRecursion('tests/acceptance/s01.test.ts', wrap(body)).problems.join()).toMatch(
        /runs the test runner itself/,
      );
    }
  });
  it('running the CLI under test is fine', () => {
    const r = lintRecursion(
      'tests/acceptance/s03.test.ts',
      wrap("spawnSync('node', ['src/cli.ts', 'hello.txt']);"),
    );
    expect(r.problems.join()).not.toMatch(/test runner/);
  });
});

import { applyEdits } from '../src/edits/apply.ts';

describe('found on a live fresh-repo build', () => {
  it('flags a frozen test that runs a build tool and matches its output', () => {
    const src = `import { execSync } from 'node:child_process';
import { it, expect } from 'vitest';
it('builds', () => {
  expect(execSync('npx vite build').toString()).toContain('Built in');
});`;
    expect(lintAcceptanceTest('tests/acceptance/s01.test.ts', src).problems.join(' ')).toMatch(
      /build tool, dev server or npx/,
    );
  });

  it('creates a file that a model "edited" before it existed, from the replacement', () => {
    const r = applyEdits(
      [
        {
          kind: 'replace',
          path: 'package.json',
          search: '{\n  "name": "x"\n}',
          replace: '{\n  "name": "cookie"\n}',
        },
      ],
      () => undefined,
    );
    expect(r.errors).toEqual([]);
    expect(r.changes.get('package.json')).toBe('{\n  "name": "cookie"\n}\n');
    // Path rules still apply.
    const bad = applyEdits(
      [{ kind: 'replace', path: '.github/workflows/x.yml', search: 'a', replace: 'b' }],
      () => undefined,
    );
    expect(bad.changes.size).toBe(0);
  });
});

describe('fs/promises used synchronously', () => {
  it('is flagged, because the test can never pass', () => {
    const src = `import fs from 'fs/promises';
import { it, expect } from 'vitest';
it('reads', () => {
  expect(JSON.parse(fs.readFileSync('package.json', 'utf8')).bin).toBeTruthy();
});`;
    expect(lintAcceptanceTest('tests/acceptance/s01.test.ts', src).problems.join(' ')).toMatch(
      /fs\/promises/,
    );
    const fine = src.replace("from 'fs/promises'", "from 'node:fs'");
    expect(lintAcceptanceTest('tests/acceptance/s01.test.ts', fine).problems.join(' ')).not.toMatch(
      /fs\/promises/,
    );
  });
});

import { parseEdits } from '../src/edits/format.ts';

describe('a SEARCH block with no separator', () => {
  const text = `FILE: vitest.config.ts
<<<<<<< SEARCH
export default {};
>>>>>>> REPLACE
`;
  it('creates the file when it does not exist yet', () => {
    const p = parseEdits(text);
    expect(p.errors).toEqual([]);
    const r = applyEdits(p.edits, () => undefined);
    expect(r.changes.get('vitest.config.ts')).toBe('export default {};\n');
  });

  it('changes nothing in an existing file it does not match', () => {
    const r = applyEdits(parseEdits(text).edits, () => 'other\n');
    expect(r.errors.length).toBe(1);
    expect(r.changes.size).toBe(0);
  });

  it('does not borrow the separator of a later block', () => {
    const two = `${text}FILE: a.ts
<<<<<<< SEARCH
old
=======
new
>>>>>>> REPLACE
`;
    const p = parseEdits(two);
    expect(p.errors).toEqual([]);
    expect(p.edits.map((e) => e.path)).toEqual(['vitest.config.ts', 'a.ts']);
  });
});

import { addVitestImports } from '../src/guards/testQuality.ts';

describe('missing vitest imports', () => {
  it('adds hooks used without an import to the existing vitest import', () => {
    const src = `import { describe, it, expect } from 'vitest';
afterAll(() => {});
describe('x', () => { it('y', () => expect(1 + 1).toBe(2)); });
`;
    const out = addVitestImports(src);
    expect(out.split('\n')[0]).toBe("import { describe, it, expect, afterAll } from 'vitest';");
  });

  it('adds an import line when there is none', () => {
    const out = addVitestImports("test('a', () => { expect(sum(1, 2)).toBe(3); });\n");
    expect(out.split('\n')[0]).toBe("import { test, expect } from 'vitest';");
  });

  it('leaves alone what is already imported, declared, or a method call', () => {
    const src = `import { it, expect } from 'vitest';
const describe = (n: string, f: () => void) => f();
it('a', () => expect(/x/.test('x')).toBe(true));
`;
    expect(addVitestImports(src)).toBe(src);
  });

  it('then passes test lint without the globals warning', () => {
    const out = addVitestImports(
      "import { it, expect } from 'vitest';\nbeforeEach(() => {});\nit('a', () => expect(f()).toBe(1));\n",
    );
    expect(lintAcceptanceTest('tests/acceptance/a.test.ts', out).warnings.join(' ')).not.toMatch(
      /globals/,
    );
  });
});

import { cleanupBetweenRenders, fixUiTest } from '../src/guards/testQuality.ts';

describe('UI tests the planner wrote in a form that cannot load', () => {
  // Built in pieces: vitest reads an environment comment anywhere in a test file, strings included.
  const ENV = '// @vitest-' + 'environment';
  const s07 = `import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../../src/App';

describe('UI', () => {
  it('shows the count', () => {
    render(<App />);
    expect(screen.getByText(/cookies: 0/i)).toBeInTheDocument();
  });
});
`;

  it('moves JSX to .tsx, adds jsdom and the jest-dom matchers (the live S07 test)', () => {
    const f = fixUiTest('tests/acceptance/s07.ui-render.test.ts', s07);
    expect(f.path).toBe('tests/acceptance/s07.ui-render.test.tsx');
    const lines = f.source.split('\n');
    expect(lines[0]).toBe(`${ENV} jsdom`);
    expect(lines[1]).toBe("import '@testing-library/jest-dom/vitest';");
  });

  it('leaves a plain logic test alone', () => {
    const src = "import { it, expect } from 'vitest';\nit('a', () => expect(1 < 2).toBe(true));\n";
    expect(fixUiTest('tests/acceptance/a.test.ts', src)).toEqual({
      path: 'tests/acceptance/a.test.ts',
      source: src,
    });
  });

  it('keeps an environment the test already chose', () => {
    const src = `${ENV} happy-dom\n${s07}`;
    expect(fixUiTest('tests/acceptance/a.test.tsx', src).source.split('\n')[0]).toBe(
      `${ENV} happy-dom`,
    );
  });
});

describe('a test that stubs window itself', () => {
  it('stays in node', () => {
    const src = `import { it, expect } from 'vitest';
(global as any).window = { localStorage: {} };
it('a', () => expect(window.localStorage).toBeTruthy());
`;
    expect(fixUiTest('tests/acceptance/s06.test.ts', src).source).toBe(src);
  });
});

describe('a test that renders the app twice (the cookie S04 reload check)', () => {
  const src = `import { it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import App from '../../src/App';
it('persists', () => {
  render(<App />);
  fireEvent.click(screen.getByTestId('cookie-button'));
  render(<App />);
  expect(screen.getByTestId('cookie-count')).toHaveTextContent('1');
});
it('other', () => {
  render(<App />);
});
`;
  it('gets cleanup() before the second render, and the import', () => {
    const out = cleanupBetweenRenders(src);
    expect(out).toContain(
      "import { render, screen, fireEvent, cleanup } from '@testing-library/react';",
    );
    expect(out.match(/cleanup\(\);/g)).toHaveLength(1);
    expect(out).toMatch(/cleanup\(\);\n {2}render\(<App \/>\);\n {2}expect/);
  });

  it('leaves a test with one render per case alone', () => {
    const one = src.replace(/ {2}render\(<App \/>\);\n {2}expect/, '  expect');
    expect(cleanupBetweenRenders(one)).toBe(one);
  });
});
