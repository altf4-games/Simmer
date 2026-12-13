import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import {
  BRAND,
  classifyRequest,
  parseRecipe,
  RECIPE_EXAMPLES,
  RECIPE_FILE,
  recipeScope,
  recipeTemplate,
  recipeText,
  scopeTable,
} from '@simmer/core';
import { repoRoot } from '../repo.ts';
import { box, rule } from '../tui/components.ts';
import { termWidth, theme, wrap } from '../tui/term.ts';
import { CliError, hint, ok, warn } from '../ui.ts';

export interface RecipeOptions {
  cwd?: string;
  check?: boolean;
  force?: boolean;
  example?: string;
  file?: string;
}

export function runRecipe(opts: RecipeOptions): void {
  const root = repoRoot(opts.cwd);
  const file = resolve(root, opts.file ?? RECIPE_FILE);
  const name = relative(root, file);
  if (opts.example !== undefined) {
    const ex = RECIPE_EXAMPLES[opts.example];
    if (!ex) {
      const t = theme();
      console.log(t.bold('Example recipes'));
      for (const [k, v] of Object.entries(RECIPE_EXAMPLES))
        console.log(`  ${t.brand(k.padEnd(16))} ${t.muted(v.summary)}`);
      if (opts.example) throw new CliError(`no example called "${opts.example}"`);
      return;
    }
    if (existsSync(file) && !opts.force)
      throw new CliError(
        `${name} already exists`,
        1,
        `${BRAND.bin} recipe --example ${opts.example} --force`,
      );
    writeFileSync(file, ex.text);
    ok(`wrote ${name} from the ${opts.example} example`);
    checkRecipe(root, file);
    return;
  }
  if (opts.check || (existsSync(file) && !opts.force)) {
    if (!existsSync(file)) throw new CliError(`no ${name} yet`, 1, `${BRAND.bin} recipe`);
    if (!opts.check)
      console.log(
        theme().muted(`${name} exists; this is how it reads (--force writes a fresh template).`),
      );
    if (!checkRecipe(root, file)) process.exitCode = 1;
    return;
  }
  writeFileSync(file, recipeTemplate(titleFromRepo(root)));
  ok(`wrote ${name}`);
  console.log(theme().muted(`  Fill in "What to build" at least, then check how it reads:`));
  hint(`${BRAND.bin} recipe --check`);
  console.log(
    theme().muted(`  Or start from an example: ${Object.keys(RECIPE_EXAMPLES).join(', ')}`),
  );
  hint(`${BRAND.bin} recipe --example habit-api --force`);
}

function titleFromRepo(root: string): string {
  const b = basename(root).replace(/[-_]+/g, ' ').trim();
  return b ? b[0]!.toUpperCase() + b.slice(1) : 'My project';
}

/** Show how the planner will read the recipe. Returns false when it cannot be used. */
export function checkRecipe(root: string, file: string): boolean {
  const t = theme();
  const w = Math.min(termWidth(), 96);
  const parsed = parseRecipe(readFileSync(file, 'utf8'));
  const name = relative(root, file) || basename(file);
  if (!parsed.recipe) {
    console.log(
      box(
        t,
        parsed.problems.flatMap((p) => wrap(`${t.block(t.unicode ? '✗' : 'x')} ${p}`, w - 6)),
        { width: w, title: t.bold(name), color: t.block },
      ).join('\n'),
    );
    return false;
  }
  const r = parsed.recipe;
  const cls = classifyRequest(recipeText(r));
  const scope = recipeScope(r, scopeTable(cls.category));
  const head = [
    ...wrap(r.what, w - 6).map((l) => t.ink(l)),
    ...(r.who ? ['', t.muted(`for: ${r.who}`)] : []),
    '',
    t.muted(
      `stack: ${r.stack ?? 'default (TypeScript, Node 22, vitest; only what the project needs)'}`,
    ),
  ];
  console.log(
    box(t, head, {
      width: w,
      title: `${t.brand(t.unicode ? '✻' : '*')} ${t.bold(r.title ?? name)}`,
      aside: t.muted(name),
    }).join('\n'),
  );
  const list = (label: string, xs: string[], mark: string, color: (s: string) => string) => {
    if (!xs.length) return;
    console.log('');
    console.log(rule(t, `${label} ${t.muted(String(xs.length))}`, w));
    for (const x of xs) {
      const [first, ...rest] = wrap(x, w - 6);
      console.log(`  ${color(mark)} ${first}`);
      for (const l of rest) console.log(`    ${l}`);
    }
  };
  const u = t.unicode;
  list('Will build', scope.inScope, '+', t.pass);
  list('Deferred', scope.deferred, '~', t.fail);
  list('Never built', scope.neverBuilt, u ? '×' : 'x', t.block);
  list('Done means (each becomes a test)', r.doneMeans, u ? '▸' : '>', t.info);
  list('Constraints', r.constraints, u ? '·' : '-', t.muted);
  if (r.notes) {
    console.log('');
    console.log(rule(t, 'Sent with every story', w));
    for (const l of wrap(r.notes, w - 4)) console.log(`  ${t.muted(l)}`);
  }
  console.log('');
  if (cls.refused) {
    warn(cls.refused);
    return false;
  }
  if (cls.brands.length)
    warn(
      `brand names found (${cls.brands.map((b) => b.brand).join(', ')}); the plan will use generic names`,
    );
  for (const x of parsed.warnings) warn(x);
  if (parsed.unknown.length)
    console.log(t.muted(`  ignored sections: ${parsed.unknown.join(', ')}`));
  if (scope.questions.length)
    console.log(
      t.muted(`  plan will still ask: ${scope.questions.map((q) => q.split(':')[0]).join(', ')}`),
    );
  ok('ready; plan from it with');
  hint(`${BRAND.bin} plan`);
  return true;
}

export const RECIPE_HELP = `A recipe is ${RECIPE_FILE} at the root of your repo: what to build, who it is for, the must-haves,
what not to build, the stack, and concrete "done means" examples that become acceptance tests.
${BRAND.bin} plan reads it when you give no request. Only "What to build" is required.`;
