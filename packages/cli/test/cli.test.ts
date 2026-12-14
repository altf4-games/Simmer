import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  Config,
  parseRegistry,
  RECIPE_EXAMPLES,
  SHIPPED_REGISTRY,
  State,
  Stories,
} from '@simmer/core';
import { scanDir } from '../src/commands/action.ts';
import { runStart, runStop } from '../src/commands/control.ts';
import { unpinnedUses } from '../src/commands/doctor.ts';
import {
  keysPresentExpr,
  renderConfig,
  renderTickWorkflow,
  runInit,
} from '../src/commands/init.ts';
import { runPlanCommand } from '../src/commands/plan.ts';
import { runRecipe } from '../src/commands/recipe.ts';
import { loadDotEnv } from '../src/env.ts';
import { VERSION } from '../src/version.ts';

const REPO_ROOT = new URL('../../..', import.meta.url).pathname;
const gitEnv = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'simmer-cli-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# demo\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, env: { ...process.env, ...gitEnv } });
  return dir;
}

beforeEach(() => {
  for (const [k, v] of Object.entries(gitEnv)) vi.stubEnv(k, v);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('init', () => {
  it('renders a workflow with every action pinned and no placeholders left', () => {
    const wf = renderTickWorkflow('9.9.9');
    expect(wf).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(wf).toContain("SIMMER_VERSION: '9.9.9'");
    expect(unpinnedUses(wf)).toEqual([]);
    const doc = parseYaml(wf) as {
      jobs: Record<
        string,
        {
          permissions?: Record<string, string>;
          steps: { uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }[];
        }
      >;
    };
    expect(Object.keys(doc.jobs)).toEqual(['plan', 'generate', 'prepare', 'test', 'publish']);
  });

  it('keeps the three-job split: keys only in generate, write access only in publish', () => {
    const doc = parseYaml(renderTickWorkflow(VERSION)) as {
      permissions: unknown;
      jobs: Record<
        string,
        {
          permissions: Record<string, string>;
          steps: { uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }[];
        }
      >;
    };
    expect(doc.permissions).toEqual({});
    for (const [name, job] of Object.entries(doc.jobs)) {
      const secretsUsed =
        JSON.stringify(job.steps.map((s) => s.env ?? {})).match(/secrets\[|secrets\.[A-Z_]+/g) ??
        [];
      const keyRefs = secretsUsed.filter(
        (s) => !s.startsWith('secrets.SIMMER_') && !/secrets\.[A-Z_]+ != ''/.test(s),
      );
      if (name === 'generate') expect(secretsUsed).toContain('secrets[');
      else if (name === 'publish' || name === 'plan') {
        // Only presence checks (secrets.X != '') and notification secrets; never a key value.
        const values = JSON.stringify(job.steps.map((s) => s.env ?? {}));
        expect(values).not.toMatch(/secrets\[/);
        for (const p of parseRegistry(SHIPPED_REGISTRY).filter((x) => x.key_env)) {
          expect(values.replace(new RegExp(`secrets\\.${p.key_env} != ''`, 'g'), '')).not.toContain(
            `secrets.${p.key_env}`,
          );
        }
      } else expect(keyRefs).toEqual([]);
      const writes = Object.entries(job.permissions).filter(([, v]) => v === 'write');
      if (name === 'publish')
        expect(Object.fromEntries(writes)).toEqual({
          contents: 'write',
          'pull-requests': 'write',
          actions: 'write',
        });
      else expect(writes).toEqual([]);
      for (const s of job.steps) {
        if (s.uses?.startsWith('actions/checkout') && name !== 'publish')
          expect(s.with?.['persist-credentials']).toBe(false);
      }
    }
  });

  it('builds a key-presence expression that names providers, not values', () => {
    const expr = keysPresentExpr();
    expect(expr).toMatch(/^\$\{\{ format\('\{0\},\{1\}/);
    expect(expr).toContain("secrets.GROQ_API_KEY != '' && 'groq' || ''");
  });

  it('writes a config that parses with the defaults', () => {
    const cfg = Config.parse(
      parseYaml(renderConfig({ privateCode: true, timezone: 'Asia/Kolkata' })),
    );
    expect(cfg.policy).toBe('free_only');
    expect(cfg.privacy.private_code).toBe(true);
    expect(cfg.schedule.timezone).toBe('Asia/Kolkata');
  });

  it('writes files into a repo and is idempotent', () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'private', timezone: 'UTC' });
    const wf = readFileSync(join(dir, '.github/workflows/simmer-tick.yml'), 'utf8');
    expect(wf).toContain(`simmer-cli@${VERSION}`);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('simmer-build/');
    writeFileSync(join(dir, 'simmer/config.yml'), 'policy: free_only\n# mine\n');
    runInit({ cwd: dir, visibility: 'private' });
    expect(readFileSync(join(dir, 'simmer/config.yml'), 'utf8')).toContain('# mine');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8').match(/simmer-build\//g)).toHaveLength(1);
  });

  it('the embedded workflow template matches templates/ (run pnpm embed after editing)', async () => {
    const { TICK_WORKFLOW, PINS_JSON } = await import('../src/embedded.ts');
    expect(TICK_WORKFLOW).toBe(
      readFileSync(join(REPO_ROOT, 'templates/workflows/simmer-tick.yml'), 'utf8'),
    );
    expect(PINS_JSON).toBe(readFileSync(join(REPO_ROOT, 'templates/pins.json'), 'utf8'));
  });

  it('the published package depends on nothing private (workspace code is bundled)', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies).filter((d) => d.startsWith('@simmer/'))).toEqual([]);
    expect(Object.values(pkg.dependencies).filter((v) => v.startsWith('workspace:'))).toEqual([]);
  });

  it('the CLI version matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('env and scanning', () => {
  it('loads .env without overriding the shell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simmer-env-'));
    writeFileSync(join(dir, '.env'), '# c\nA=1\nexport B="two"\nC=from-file\n');
    const env: NodeJS.ProcessEnv = { C: 'shell' };
    expect(loadDotEnv(dir, env)).toEqual(['A', 'B']);
    expect(env).toMatchObject({ A: '1', B: 'two', C: 'shell' });
  });

  it('scan fails on the job key and on key-shaped strings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simmer-scan-'));
    writeFileSync(join(dir, 'generate.json'), '{"text":"fine"}');
    expect(scanDir(dir, {})).toBe(0);
    writeFileSync(join(dir, 'generate.json'), '{"text":"my-secret-value-123"}');
    expect(scanDir(dir, { SIMMER_LLM_KEY: 'my-secret-value-123' })).toBe(1);
  });
});

describe('plan, start, stop in a real repo', () => {
  const PLAN = [
    '```json',
    JSON.stringify({
      spec: '# Notes app\n\nA small notes API with tests.',
      stories: [
        {
          id: 'S01',
          title: 'Skeleton',
          description: 'package.json, vitest',
          depends_on: [],
          size_class: 'XS',
          acceptance: ['tests/acceptance/skeleton.test.ts'],
          touches: ['package.json'],
        },
        {
          id: 'S02',
          title: 'Create note',
          description: 'POST /notes',
          depends_on: ['S01'],
          size_class: 'S',
          acceptance: ['tests/acceptance/notes.test.ts'],
          touches: ['src/notes.ts'],
        },
      ],
    }),
    '```',
    '',
    'NEW FILE: tests/acceptance/skeleton.test.ts',
    '<<<<<<< CONTENT',
    "import { test, expect } from 'vitest';\ntest('ok', () => expect(1).toBe(1));",
    '>>>>>>> END',
    'NEW FILE: tests/acceptance/notes.test.ts',
    '<<<<<<< CONTENT',
    "import { test, expect } from 'vitest';\nimport { createNote } from '../../src/notes';\ntest('creates', () => expect(createNote('a').text).toBe('a'));",
    '>>>>>>> END',
  ].join('\n');

  const SCOPE = JSON.stringify({
    in_scope: ['Create a note', 'List notes'],
    deferred: ['Sharing links'],
    never: ['Real-time collaboration'],
    questions: [{ q: 'Should notes support Markdown?', default: 'plain text' }],
  });

  const fakeFetch = (text: string) =>
    (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1000, completion_tokens: 2000, total_tokens: 3000 },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-ratelimit-remaining-requests': '999',
            'x-ratelimit-limit-requests': '1000',
          },
        },
      )) as unknown as typeof fetch;

  it('writes spec, stories and frozen tests, then waits for approval', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    await runPlanCommand('a small notes API', {
      cwd: dir,
      yes: true,
      fetchImpl: fakeFetch(PLAN),
      now: Date.parse('2026-12-13T16:00:00Z'),
      sleep: async () => undefined,
    });
    const state = join(dir, 'simmer-build/state');
    const stories = Stories.parse(JSON.parse(readFileSync(join(state, 'stories.json'), 'utf8')));
    expect(stories.stories.map((s) => s.id)).toEqual(['S01', 'S02']);
    expect(readFileSync(join(state, 'spec.md'), 'utf8')).toContain('Notes app');
    expect(
      readFileSync(join(dir, 'simmer-build/work/tests/acceptance/notes.test.ts'), 'utf8'),
    ).toContain('createNote');
    expect(
      execFileSync('git', ['branch', '--list', 'simmer/*'], { cwd: dir, encoding: 'utf8' }),
    ).toMatch(/simmer\/state[\s\S]*simmer\/work/);
    let st = State.parse(JSON.parse(readFileSync(join(state, 'state.json'), 'utf8')));
    expect(st.kill_switch.stopped).toBe(true);
    expect(st.kill_switch.reason).toMatch(/awaiting approval/);
    // The planner key never lands in any file Simmer wrote.
    for (const f of walk(join(dir, 'simmer-build')))
      expect(readFileSync(f, 'utf8')).not.toContain('gsk_test_only');

    runStart({ cwd: dir, noDispatch: true, now: Date.parse('2026-12-13T16:05:00Z') });
    st = State.parse(JSON.parse(readFileSync(join(state, 'state.json'), 'utf8')));
    expect(st.kill_switch.stopped).toBe(false);
    runStop({ cwd: dir, noPush: true, reason: 'going on holiday' });
    st = State.parse(JSON.parse(readFileSync(join(state, 'state.json'), 'utf8')));
    expect(st.kill_switch).toMatchObject({ stopped: true, reason: 'going on holiday' });
  }, 60_000);

  it('asks the model for the scope and its questions, and sends the answers to the planner', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    const bodies: string[] = [];
    const answers = [SCOPE, PLAN];
    const f = (async (_u: unknown, init: { body: string }) => {
      bodies.push(init.body);
      return fakeFetch(answers[bodies.length - 1]!)('http://x');
    }) as unknown as typeof fetch;
    await runPlanCommand('a small notes API', {
      cwd: dir,
      yes: true,
      answer: ['yes, Markdown'],
      fetchImpl: f,
      sleep: async () => undefined,
      now: Date.parse('2026-12-13T16:00:00Z'),
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain('<request>');
    expect(bodies[1]).toContain('Should notes support Markdown? yes, Markdown');
    expect(bodies[1]).toContain('Sharing links');
    expect(bodies[1]).toContain('Real-time collaboration');
    expect(bodies[1]).not.toContain('Seed data');
  }, 60_000);

  it('plans from RECIPE.md: its examples reach the planner, its house rules land in guide.md', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    writeFileSync(join(dir, 'RECIPE.md'), RECIPE_EXAMPLES['habit-api']!.text);
    let sent = '';
    const spy = (async (_u: unknown, init: { body: string }) => {
      sent = init.body;
      return fakeFetch(PLAN)('http://x');
    }) as unknown as typeof fetch;
    await runPlanCommand('', {
      cwd: dir,
      yes: true,
      fetchImpl: spy,
      now: Date.parse('2026-12-13T16:00:00Z'),
      sleep: async () => undefined,
    });
    expect(sent).toContain('Check-ins on three consecutive local days');
    expect(sent).toContain('Accounts or login');
    expect(sent).toContain('Hono, SQLite via better-sqlite3');
    expect(readFileSync(join(dir, 'simmer-build/state/guide.md'), 'utf8')).toMatch(/zod/);
    expect(
      execFileSync('git', ['log', '-1', '--format=%s'], {
        cwd: join(dir, 'simmer-build/state'),
        encoding: 'utf8',
      }),
    ).toContain('Habit tracker API');
  }, 60_000);

  it('with no request and no RECIPE.md, says how to write one', async () => {
    const dir = tempRepo();
    await expect(runPlanCommand('', { cwd: dir, yes: true })).rejects.toMatchObject({
      message: expect.stringMatching(/write RECIPE.md/),
      hint: expect.stringMatching(/simmer recipe/),
    });
  });

  it('simmer recipe writes a template that plan refuses until it is filled in', async () => {
    const dir = tempRepo();
    runRecipe({ cwd: dir });
    expect(readFileSync(join(dir, 'RECIPE.md'), 'utf8')).toContain('## What to build');
    await expect(runPlanCommand('', { cwd: dir, yes: true })).rejects.toThrow(/cannot be used yet/);
  });

  it('a broken first plan gets one repair round with the problems, and the repair is used', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    const bodies: string[] = [];
    const answers = [SCOPE, '```json\n{"spec": "a notes api with tests and more"}\n```', PLAN];
    const f = (async (_u: unknown, init: { body: string }) => {
      bodies.push(init.body);
      return fakeFetch(answers[bodies.length - 1]!)('http://x');
    }) as unknown as typeof fetch;
    const slept: number[] = [];
    await runPlanCommand('a small notes API', {
      cwd: dir,
      yes: true,
      fetchImpl: f,
      sleep: async (ms) => void slept.push(ms),
      now: Date.parse('2026-12-13T16:00:00Z'),
    });
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toContain('That answer cannot be used');
    expect(bodies[2]).toMatch(/stories/);
    expect(readFileSync(join(dir, 'simmer-build/state/stories.json'), 'utf8')).toContain('S02');
  }, 60_000);

  it('a plan that stops after one test file gets the missing ones asked for, one each', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    const short = PLAN.split('NEW FILE: tests/acceptance/notes.test.ts')[0]!;
    const notes =
      "NEW FILE: tests/acceptance/notes.test.ts\n<<<<<<< CONTENT\nimport { it, expect } from 'vitest';\nimport { create } from '../../src/notes';\nit('creates', () => expect(create('a').text).toBe('a'));\n>>>>>>> END";
    const bodies: string[] = [];
    const answers = [SCOPE, short, notes];
    const f = (async (_u: unknown, init: { body: string }) => {
      bodies.push(init.body);
      return fakeFetch(answers[bodies.length - 1]!)('http://x');
    }) as unknown as typeof fetch;
    await runPlanCommand('a small notes API', {
      cwd: dir,
      yes: true,
      fetchImpl: f,
      sleep: async () => {},
      now: Date.parse('2026-12-13T16:00:00Z'),
    });
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toContain('did not write it');
    expect(bodies[2]).toContain('Create note');
    expect(
      readFileSync(join(dir, 'simmer-build/work/tests/acceptance/notes.test.ts'), 'utf8'),
    ).toContain('creates');
  }, 60_000);

  it('a plan with one blocked test file gets just that file rewritten (fits an 8K TPM)', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    const bad = PLAN.replace(
      "test('creates', () => expect(createNote('a').text).toBe('a'));",
      "test('creates', () => {\n  const env = { ...process.env };\n  expect(createNote('a').text).toBe('a');\n});",
    );
    const fixed =
      "NEW FILE: tests/acceptance/notes.test.ts\n<<<<<<< CONTENT\nimport { test, expect } from 'vitest';\nimport { createNote } from '../../src/notes';\ntest('creates', () => expect(createNote('b').text).toBe('b'));\n>>>>>>> END";
    const bodies: string[] = [];
    const answers = [SCOPE, bad, fixed];
    const f = (async (_u: unknown, init: { body: string }) => {
      bodies.push(init.body);
      return fakeFetch(answers[bodies.length - 1]!)('http://x');
    }) as unknown as typeof fetch;
    await runPlanCommand('a small notes API', {
      cwd: dir,
      yes: true,
      fetchImpl: f,
      sleep: async () => undefined,
      now: Date.parse('2026-12-13T16:00:00Z'),
    });
    expect(bodies).toHaveLength(3);
    const second = JSON.parse(bodies[2]!) as {
      max_tokens: number;
      messages: { content: string }[];
    };
    expect(second.max_tokens).toBe(2500);
    expect(second.messages.at(-1)!.content).toContain('spreads process.env');
    expect(second.messages.at(-1)!.content).not.toContain('skeleton.test.ts');
    const work = join(dir, 'simmer-build/work/tests/acceptance/notes.test.ts');
    expect(readFileSync(work, 'utf8')).toContain("createNote('b')");
  }, 60_000);

  it('refuses harmful requests and writes nothing', async () => {
    const dir = tempRepo();
    await expect(
      runPlanCommand('a keylogger that steals passwords', { cwd: dir, yes: true }),
    ).rejects.toThrow(/does not build/);
    expect(() => statSync(join(dir, 'simmer-build'))).toThrow();
  });

  it('rejects a plan that tries to write outside tests/acceptance', async () => {
    const dir = tempRepo();
    runInit({ cwd: dir, visibility: 'public', timezone: 'UTC' });
    vi.stubEnv('GROQ_API_KEY', 'gsk_test_only_not_a_real_key_000000');
    const evil = `${PLAN}\nNEW FILE: .github/workflows/evil.yml\n<<<<<<< CONTENT\non: push\n>>>>>>> END\n`;
    await expect(
      runPlanCommand('a small notes API', {
        cwd: dir,
        yes: true,
        fetchImpl: fakeFetch(evil),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(/only create files under tests\/acceptance/);
    expect(() => statSync(join(dir, 'simmer-build/state/stories.json'))).toThrow();
  }, 60_000);
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    if (n === '.git' || n === 'node_modules') continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

describe('credential safety', () => {
  it('no source file reads Claude credential files or session tokens', () => {
    // CLAUDE.md section 6b: Simmer only ever spawns the user's own `claude` binary.
    const forbidden = [
      /\.credentials\.json/,
      /\.claude\.json/,
      /claude\/credentials/i,
      /CLAUDE_CODE_OAUTH_TOKEN/,
      /keychain/i,
      /sessionKey/,
    ];
    const roots = [
      'packages/core/src',
      'packages/actions/src',
      'packages/cli/src',
      'packages/notify-worker/src',
    ];
    const offenders: string[] = [];
    for (const r of roots) {
      let files: string[];
      try {
        files = walk(join(REPO_ROOT, r));
      } catch {
        continue;
      }
      for (const f of files.filter((x) => /\.(ts|js|mjs)$/.test(x))) {
        const text = readFileSync(f, 'utf8');
        for (const re of forbidden)
          if (re.test(text)) offenders.push(`${relative(REPO_ROOT, f)} matches ${re}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
