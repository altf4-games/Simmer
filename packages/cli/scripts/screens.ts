// Dev tool: records the real output of several commands on a demo repo, as ANSI text, for the
// README screenshots. The clock is pinned to 01:12 IST so the night strip and waits have content.
// Usage: node --conditions=source scripts/screens.ts <out-dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] ?? '';
if (!out) throw new Error('usage: screens <out-dir>');
mkdirSync(out, { recursive: true });

const NOW = Date.parse('2026-12-13T19:42:00Z');
Date.now = () => NOW;
process.env.FORCE_COLOR = '3';
process.env.COLUMNS = '86';
process.env.GROQ_API_KEY = 'unused-for-screens';
for (const k of ['OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'NO_COLOR']) delete process.env[k];

const { buildDemo } = await import('../src/demo.ts');
const { runStatus, runStory, runLog } = await import('../src/commands/dash.ts');
const { runEta } = await import('../src/commands/control.ts');
const { runRecipe } = await import('../src/commands/recipe.ts');
const { runWelcome } = await import('../src/commands/welcome.ts');

function capture(name: string, fn: () => void): void {
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const log = console.log;
  process.stdout.write = ((c: string | Uint8Array) => {
    chunks.push(String(c));
    return true;
  }) as typeof process.stdout.write;
  console.log = (...a: unknown[]) => void chunks.push(`${a.map(String).join(' ')}\n`);
  try {
    fn();
  } finally {
    process.stdout.write = write;
    console.log = log;
  }
  writeFileSync(join(out, `${name}.ansi`), chunks.join(''));
  console.log(`wrote ${name}`);
}

const demo = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-screens-')), 'habit-tracker'), NOW);
// Mid-tick rather than waiting: S05 is being retried on the model that still has quota.
execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/you/habit-tracker.git'], {
  cwd: demo,
});
const statePath = join(demo, 'simmer-build/state/state.json');
const st = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
st.next_wake = null;
writeFileSync(statePath, JSON.stringify(st, null, 2));

capture('status', () => runStatus({ cwd: demo, now: NOW }));
capture('story', () => runStory({ cwd: demo, id: 'S05', now: NOW }));
capture('log', () => runLog({ cwd: demo, limit: 16 }));
capture('eta', () => runEta({ cwd: demo, now: NOW }));

const fresh = join(mkdtempSync(join(tmpdir(), 'simmer-screens-')), 'wordcount');
mkdirSync(fresh);
execFileSync('git', ['init', '-q'], { cwd: fresh });
capture('welcome', () => {
  process.chdir(fresh);
  runWelcome();
});
capture('recipe', () => runRecipe({ cwd: fresh, example: 'wordcount-cli' }));
