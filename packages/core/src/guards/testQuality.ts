/**
 * Static checks on frozen acceptance tests and on patches, with no code execution.
 *
 * Tests are the definition of done, so a vacuous test (no assertions, `expect(1).toBe(1)`, a
 * skipped case) lets any patch "pass". And models given feedback loops learn to special-case the
 * exact values a test uses (ImpossibleBench, arXiv 2510.20270), which frozen tests alone do not
 * stop. Both checks are heuristics: they catch the common shapes, not every trick.
 */

export interface TestLint {
  /** The test cannot serve as a gate. */
  problems: string[];
  /** The test works but is likely flaky or weak. */
  warnings: string[];
}

const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Assertions whose subject is only a literal: expect(1), expect('a'), expect(true). */
const LITERAL_EXPECT =
  /\bexpect\(\s*(?:-?\d[\d_.]*|'[^']*'|"[^"]*"|`[^`$]*`|true|false|null|undefined)\s*\)/g;
const ANY_EXPECT = /\b(?:expect|assert(?:\.\w+)?)\s*\(/g;

const RUNS_TESTS =
  /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa)\s*\(\s*[`'"](?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa)\s*\(\s*[`'"](?:npx\s+|pnpm\s+(?:exec\s+)?)?(?:vitest|jest)\b/;

// Builds, dev servers and package runners inside a test: slow, need tools that may not be
// installed, and match on output text that changes between versions. (Seen live: a skeleton test
// ran `npx vite build` and expected "Built in"; Vite prints "built in". No model could pass it.)
const RUNS_TOOLS =
  /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa)\s*\(\s*[`'"](?:npx|pnpm\s+(?:exec|dlx)|yarn\s+dlx|bunx|npm\s+(?:run\s+)?(?:build|dev|start)|vite|tsc|webpack|next|astro)\b/;

/** `import fs from 'fs/promises'` then `fs.readFileSync(...)`: a TypeError in every run. */
function syncOnPromises(src: string): boolean {
  const names = [
    ...src.matchAll(/import\s+(?:\*\s+as\s+)?(\w+)\s+from\s+['"](?:node:)?fs\/promises['"]/g),
  ].map((m) => m[1]);
  return names.some((n) => new RegExp(`\\b${n}\\.\\w+Sync\\s*\\(`).test(src));
}

const VITEST_HELPERS = [
  'describe',
  'it',
  'test',
  'expect',
  'vi',
  'beforeAll',
  'afterAll',
  'beforeEach',
  'afterEach',
];

/**
 * Add vitest helpers a test uses but never imports. Without `globals: true` such a test fails
 * with "afterAll is not defined" no matter what the code does (seen live: three of five planner
 * tests in one plan). The fix is mechanical, so it is made here rather than sent back.
 */
export function addVitestImports(source: string): string {
  const src = strip(source);
  const imported = new Set<string>();
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]vitest['"]/g))
    for (const n of (m[1] ?? '').split(','))
      imported.add(
        n
          .trim()
          .split(/\s+as\s+/)
          .pop() ?? '',
      );
  const missing = VITEST_HELPERS.filter(
    (h) =>
      !imported.has(h) &&
      new RegExp(`(?<![.\\w$])${h}\\s*[.(]`).test(src) &&
      // Declared in the file itself: not ours to import.
      !new RegExp(`\\b(?:const|let|var|function|class|import)\\s+(?:\\*\\s+as\\s+)?${h}\\b`).test(
        src,
      ),
  );
  if (!missing.length) return source;
  const existing = /import\s*\{([^}]*)\}\s*from\s*(['"])vitest\2\s*;?/.exec(source);
  if (existing) {
    const names = existing[1]!.trim().replace(/,\s*$/, '');
    const line = `import { ${[names, ...missing].filter(Boolean).join(', ')} } from 'vitest';`;
    return (
      source.slice(0, existing.index) + line + source.slice(existing.index + existing[0].length)
    );
  }
  return `import { ${missing.join(', ')} } from 'vitest';\n${source}`;
}

const JEST_DOM_MATCHERS =
  /\.(?:toBeInTheDocument|toHaveTextContent|toBeVisible|toHaveAttribute|toBeDisabled|toBeEnabled|toHaveClass|toHaveValue|toHaveStyle|toBeChecked|toHaveFocus)\s*\(/;

/**
 * Make a planner-written UI test loadable: JSX needs a .tsx file, DOM tests need the jsdom
 * environment, and jest-dom matchers need their import. Seen live: a React test in a .test.ts
 * file failed to parse on every attempt, so no model could ever pass it. Each fix is mechanical,
 * so it is made here; the implementer still has to add the packages to devDependencies.
 */
export function fixUiTest(path: string, source: string): { path: string; source: string } {
  const src = strip(source);
  let out = source;
  let file = path;
  if (/\.(?:test|spec)\.ts$/.test(file) && /<[A-Z][\w.]*[\s/>]|<>|<\/[A-Za-z]/.test(src))
    file = file.replace(/\.ts$/, '.tsx');
  // `window` alone is not enough: tests often stub it themselves and run in node (seen live:
  // a localStorage test that defines its own window passed in node and would break under jsdom).
  const dom =
    /from\s+['"]@testing-library\//.test(src) ||
    (/\bdocument\.\w/.test(src) && !/\.document\s*=/.test(src));
  if (dom && !/@vitest-environment/.test(source)) out = `// @vitest-environment jsdom\n${out}`;
  if (JEST_DOM_MATCHERS.test(src) && !/['"]@testing-library\/jest-dom/.test(src)) {
    const lines = out.split('\n');
    const at = lines[0]?.startsWith('// @vitest-environment') ? 1 : 0;
    lines.splice(at, 0, "import '@testing-library/jest-dom/vitest';");
    out = lines.join('\n');
  }
  out = cleanupBetweenRenders(out);
  return { path: file, source: out };
}

export function lintAcceptanceTest(
  path: string,
  source: string,
  opts: { skeleton?: boolean } = {},
): TestLint {
  const problems: string[] = [];
  const warnings: string[] = [];
  const src = strip(source);
  const name = path.split('/').pop() ?? path;
  if (!/\b(?:test|it)\s*\(/.test(src)) problems.push(`${name} defines no test`);
  if (/\b(?:test|it|describe)\.(?:only|skip|todo)\b|\bx(?:it|describe|test)\s*\(/.test(src))
    problems.push(`${name} skips or focuses tests (.only/.skip/.todo); every test must run`);
  const all = src.match(ANY_EXPECT)?.length ?? 0;
  const literal = src.match(LITERAL_EXPECT)?.length ?? 0;
  if (all === 0) problems.push(`${name} has no assertions`);
  else if (literal === all && !opts.skeleton)
    problems.push(`${name} only asserts on literals (like expect(1).toBe(1)), so it tests nothing`);
  const importsCode =
    /\bfrom\s+['"](?:\.\.\/)+(?!tests\/)[^'"]+['"]|\bimport\(\s*['"](?:\.\.\/)+|\brequire\(\s*['"](?:\.\.\/)+|\b(?:execFile|execa|spawn|exec)(?:Sync)?\s*\(/.test(
      src,
    );
  if (!importsCode && !opts.skeleton)
    warnings.push(`${name} does not import or run any project code; check that it tests the story`);
  if (/\bfetch\s*\(\s*['"`]https?:|\bhttps?\.(?:get|request)\s*\(\s*['"`]https?:/.test(src))
    problems.push(`${name} calls the network; tests run with no network`);
  // A test that runs the test runner starts itself again, without end (seen live: S01 ran
  // `npm test` and filled the machine's memory).
  if (RUNS_TESTS.test(src))
    problems.push(
      `${name} runs the test runner itself (npm test, vitest, ...); that starts this test again without end. Check the config files instead`,
    );
  else if (/\b(?:vitest|vite|jest)\.config\b/.test(src))
    problems.push(
      `${name} checks the test runner's own config file; how tests run is the harness's job, and such checks push the project into configs that hide the acceptance tests. Test the behaviour instead`,
    );
  else if (syncOnPromises(src))
    problems.push(
      `${name} imports fs/promises but calls a synchronous function (readFileSync, existsSync, ...) on it; those only exist on node:fs, so the test can never pass`,
    );
  else if (RUNS_TOOLS.test(src))
    problems.push(
      `${name} runs a build tool, dev server or npx inside a test; that is slow, needs tools that may not be installed, and depends on their output text. Import the code and check it, or check the config files`,
    );
  if (
    /\b(?:Date\.now|new Date)\s*\(\s*\)|Math\.random\s*\(/.test(src) &&
    !/useFakeTimers|setSystemTime|vi\.mock|seed/.test(src)
  )
    warnings.push(`${name} uses the clock or randomness without fakes; it may be flaky`);
  const hooks = ['afterAll', 'afterEach', 'beforeAll', 'beforeEach', 'vi'].filter(
    (h) =>
      new RegExp(`\\b${h}\\s*[.(]`).test(src) &&
      !new RegExp(`import\\s*\\{[^}]*\\b${h}\\b[^}]*\\}\\s*from\\s*['"]vitest['"]`).test(src),
  );
  if (hooks.length)
    warnings.push(
      `${name} uses ${hooks.join(', ')} without importing ${hooks.length === 1 ? 'it' : 'them'} from vitest; it needs globals: true in the vitest config`,
    );
  if (/\bsetTimeout\s*\(|\bsleep\s*\(/.test(src) && !/useFakeTimers/.test(src))
    warnings.push(`${name} waits on real timers; it may be slow or flaky`);
  return { problems, warnings };
}

// ---- special-casing --------------------------------------------------------------------------

/** Distinctive literals from test files: strings of 4+ chars and numbers of 3+ digits. */
export function testLiterals(sources: string[]): Set<string> {
  const out = new Set<string>();
  for (const s of sources.map(strip)) {
    for (const m of s.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.){4,80})\1/g)) {
      const v = m[2]!;
      if (/^\.{0,2}\//.test(v) || /^(vitest|node:|@|[a-z-]+$)/.test(v)) continue; // paths, modules, bare words like 'utf8'
      out.add(v);
    }
    for (const m of s.matchAll(/(?<![\w.])(-?\d{3,})(?![\w.])/g)) out.add(m[1]!);
  }
  return out;
}

const UNDER_TEST =
  /process\.env\.(?:VITEST\w*|JEST_WORKER_ID|NODE_ENV\s*={2,3}\s*['"]test['"])|import\.meta\.vitest|typeof\s+(?:vi|jest|describe)\s*!==?\s*['"]undefined['"]|\bglobalThis\.(?:vi|expect)\b/;

export interface SpecialCaseHit {
  path: string;
  line: string;
  why: string;
}

/**
 * Lines a patch adds to non-test files that compare against a test's exact values or detect the
 * test runner. `changes` maps path to new content; `before` reads the old content.
 */
export function specialCaseHits(
  changes: Map<string, string | null>,
  before: (path: string) => string | undefined,
  testSources: string[],
): SpecialCaseHit[] {
  const lits = testLiterals(testSources);
  const hits: SpecialCaseHit[] = [];
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [path, content] of changes) {
    if (content === null || /(^|\/)tests?\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
    const old = new Set((before(path) ?? '').split('\n').map((l) => l.trim()));
    for (const raw of content.split('\n')) {
      const line = raw.trim();
      if (!line || old.has(line)) continue;
      if (UNDER_TEST.test(line)) {
        hits.push({ path, line, why: 'detects the test runner' });
        continue;
      }
      if (!/===?|!==?|\bcase\b|\.(?:includes|startsWith|endsWith)\(/.test(line)) continue;
      for (const v of lits) {
        const q = `['"\`]${esc(v)}['"\`]`;
        const re = /^-?\d+$/.test(v)
          ? new RegExp(
              `(?:[!=]==?\\s*${esc(v)}(?![\\d.])|(?<![\\w.])${esc(v)}\\s*[!=]==?|\\bcase\\s+${esc(v)}\\b)`,
            )
          : new RegExp(
              `(?:[!=]==?\\s*${q}|${q}\\s*[!=]==?|\\bcase\\s+${q}|\\.(?:includes|startsWith|endsWith)\\(\\s*${q})`,
            );
        if (re.test(line)) {
          hits.push({
            path,
            line: line.slice(0, 160),
            why: `compares against the test value ${JSON.stringify(v.slice(0, 40))}`,
          });
          break;
        }
      }
    }
  }
  return hits;
}

/**
 * A test that renders the app a second time ("simulate a reload") without removing the first copy
 * finds every element twice, and `getByTestId` fails whatever the code does (seen live: a cookie
 * clicker's persistence story was parked for it). Add `cleanup()` before each later render.
 */
export function cleanupBetweenRenders(source: string): string {
  if (!/from\s+['"]@testing-library\/react['"]/.test(source)) return source;
  const lines = source.split('\n');
  const out: string[] = [];
  let renders = 0;
  let added = false;
  for (const l of lines) {
    if (/^\s*(?:it|test)(?:\.\w+)?\s*\(/.test(l)) renders = 0;
    if (/^\s*(?:const\s+\w+\s*=\s*|const\s*\{[^}]*\}\s*=\s*)?render\s*\(/.test(l)) {
      renders++;
      if (renders > 1 && !/^\s*cleanup\(\);?\s*$/.test(out.at(-1) ?? '')) {
        out.push(`${/^\s*/.exec(l)![0]}cleanup();`);
        added = true;
      }
    }
    out.push(l);
  }
  if (!added) return source;
  let text = out.join('\n');
  const imp = /import\s*\{([^}]*)\}\s*from\s*(['"])@testing-library\/react\2;?/.exec(text);
  if (imp && !/\bcleanup\b/.test(imp[1]!))
    text = text.replace(
      imp[0],
      imp[0].replace(
        /\{([^}]*)\}/,
        (_m, names: string) => `{${names.replace(/\s*$/, '')}, cleanup }`,
      ),
    );
  return text;
}
