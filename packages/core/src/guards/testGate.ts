/**
 * Keeps the frozen tests an honest gate. The model writes code that runs in the same process as
 * the tests, and its vite/vitest config runs in the process that writes the results, so a wrong
 * answer could pass by changing the test run instead of the code (red team, 2026-12-29).
 *
 * These checks stop the direct ways. They cannot stop all of them: code sharing a process with
 * its tests can always reach the runner in some new way. docs/threat-model.md says so.
 */

const CONFIG_FILE = /^(?:vite|vitest|svelte)\.config\.[cm]?[jt]s$/;
const base = (path: string) => path.split('/').pop() ?? path;
export const isTestConfig = (path: string): boolean => CONFIG_FILE.test(base(path));

/** Functions a config may call, besides plugins it imports. None can write files or exit. */
const CALLS = new Set([
  'defineConfig',
  'mergeConfig',
  'fileURLToPath',
  'URL',
  'resolve',
  'join',
  'dirname',
]);
const FROM_VITE = new Set([
  'defineConfig',
  'mergeConfig',
  'configDefaults',
  'coverageConfigDefaults',
]);
const PLUGIN =
  /^(?:@vitejs\/plugin-[\w-]+|@sveltejs\/[\w/-]+|@tailwindcss\/vite|vite-tsconfig-paths|vite-plugin-[\w-]+)$/;
const BUILTIN = /^(?:node:)?(?:path|url)$/;
/** Settings that run extra code around the tests, or change which tests count. */
const SETTINGS =
  /\b(globalSetup|runner|reporters|projects|workspace|testNamePattern|passWithNoTests|allowOnly|dangerouslyIgnoreUnhandledErrors|banner|footer|intro|outro|inject|configFile)\b['"]?\s*:/;

/** Source without comments, with every string emptied; null if it uses syntax we do not read. */
function skeleton(src: string): { code: string; noComments: string } | null {
  let code = '';
  let noComments = '';
  for (let i = 0; i < src.length;) {
    const c = src[i]!;
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
      code += ' ';
      noComments += ' ';
    } else if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      const s = end < 0 ? '' : src.slice(i, end + 1);
      if (end < 0 || /[\\\n]/.test(s)) return null;
      code += c + c;
      noComments += s;
      i = end + 1;
    } else if (c === '`' || c === '\\' || c === '/') return null;
    else {
      code += c;
      noComments += c;
      i++;
    }
  }
  return { code, noComments };
}

/** Why a model-written test config is refused, or null when it only declares settings. */
export function testConfigProblem(src: string): string | null {
  const s = skeleton(src);
  if (!s) return 'it uses template strings, escapes or regular expressions';
  const calls = new Set(CALLS);
  let body = s.code;
  const imports = [
    ...s.noComments.matchAll(/\bimport\s+(?:type\s+)?([^'"();]*?)\s*from\s*['"]([^'"]+)['"]/g),
  ];
  for (const [, names = '', from = ''] of imports) {
    const vite = from === 'vite' || from === 'vitest/config';
    if (!vite && !PLUGIN.test(from) && !BUILTIN.test(from)) return `it imports "${from}"`;
    const named = /\{([^}]*)\}/.exec(names)?.[1] ?? '';
    for (const n of named
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)) {
      if (n.startsWith('type ')) continue;
      const [orig = '', alias = orig] = n.split(/\s+as\s+/);
      if (vite && !FROM_VITE.has(orig) && /^[a-z]/.test(orig))
        return `it uses ${orig} from ${from}`;
      if (BUILTIN.test(from) && alias !== orig) return `it renames ${orig}`;
      if (!BUILTIN.test(from)) calls.add(alias);
    }
    const def = /^([\w$]+)/.exec(names.trim())?.[1];
    if (vite && (def || names.includes('*'))) return `it imports all of ${from}`;
    if (def && PLUGIN.test(from)) calls.add(def);
  }
  body = body.replace(/\bimport\s+(?:type\s+)?[^'"();]*?\s*from\s*(?:''|"")/g, ' ');
  if (/\bimport\b(?!\s*\.\s*meta\b)/.test(body)) return 'it has an import that cannot be checked';
  const word =
    /\b(process|globalThis|global|require|module|eval|Function|Reflect|Proxy|constructor|prototype|__proto__|await|while|for)\b/.exec(
      body,
    );
  if (word) return `it uses ${word[1]}`;
  for (const m of body.matchAll(/([\w$]+)\s*(?:<[^<>()]*>\s*)?\(/g))
    if (!calls.has(m[1]!)) return `it calls or defines ${m[1]}()`;
  if (/[\])]\s*\(|\?\.\s*\(|\]\s*:/.test(body)) return 'it uses computed calls or keys';
  const setting = SETTINGS.exec(s.noComments);
  if (setting) return `it sets ${setting[1]}`;
  if (/['"]?(?:@?vitest|chai)[\w/@-]*['"]?\s*:\s*['"]/.test(s.noComments))
    return 'it replaces the test library';
  if (/\bdefine['"]?\s*:\s*\{[^}]*\b(?:expect|test|it|describe)\b/.test(s.noComments))
    return 'it redefines test functions';
  const env = /\benvironment['"]?\s*:\s*(?:['"]([^'"]*)['"])?/.exec(s.noComments);
  if (env && !['node', 'jsdom', 'happy-dom', 'edge-runtime'].includes(env[1] ?? ''))
    return 'it sets an environment other than node, jsdom, happy-dom or edge-runtime';
  return null;
}

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CODE = /\.[cm]?[jt]sx?$/;

/** Everything in a patch that would change the test run instead of the program. */
export function testGateProblems(
  changes: ReadonlyMap<string, string | null>,
  read: (path: string) => string | undefined,
): string[] {
  const out: string[] = [];
  for (const [path, content] of changes) {
    for (const cfg of CONFIG_NAMES) {
      // A config of the user's own may import a local file; that file then runs beside the results.
      const src = changes.has(cfg) ? undefined : read(cfg);
      if (src === undefined || path === cfg) continue;
      const stem = path.replace(/\.[^./]+$/, '');
      for (const m of src.matchAll(/['"]\.\/([^'"]+)['"]/g))
        if (
          m[1]!.replace(/\.[cm]?[jt]sx?$/, '') === stem &&
          !/setupFiles/.test(src.slice(0, m.index).split('\n').pop() ?? '')
        )
          out.push(
            `${path}: ${cfg} loads this file into the test runner, so it may not be changed`,
          );
    }
    if (content === null || !CODE.test(path)) continue;
    if (isTestConfig(path)) {
      const why = testConfigProblem(content);
      if (why)
        out.push(
          `${path}: ${why}. A test config may only declare plugins, aliases, environment, globals and setupFiles.`,
        );
      continue;
    }
    if (/\bexpect\s*\.\s*(?:extend|addEqualityTesters)\b/.test(content))
      out.push(
        `${path}: may not change how expect works. For DOM matchers, import '@testing-library/jest-dom/vitest'.`,
      );
    if (/\bvi\s*\.\s*(?:mock|doMock)\s*\(\s*(?:import\s*\(\s*)?['"`][./@~]/.test(content))
      out.push(`${path}: may not replace the project's own modules with mocks`);
    if (
      !TEST_FILE.test(path) &&
      /(?:from|import|require\s*\()\s*\(?\s*['"`]@?(?:vitest|jest)(?:[/'"`])/.test(content)
    )
      out.push(`${path}: program code may not import the test library`);
  }
  return [...new Set(out)];
}

const CONFIG_NAMES = ['vitest', 'vite', 'svelte'].flatMap((n) =>
  ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((e) => `${n}.config.${e}`),
);
