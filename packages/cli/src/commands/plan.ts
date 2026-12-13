import { createInterface } from 'node:readline/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  BRAND,
  buildPlannerPrompt,
  classifyRequest,
  emptyState,
  estimateTokens,
  findCycle,
  mapRecipe,
  parseRecipe,
  type Recipe,
  RECIPE_FILE,
  recipePlannerNotes,
  recipeRequest,
  recipeScope,
  recipeText,
  type ModelRef,
  parsePlan,
  recordHttp,
  route,
  type ScopeTable,
  scopeTable,
  SHIPPED_REGISTRY,
  specHash,
  type Stories,
} from '@simmer/core';
import {
  callModel,
  commit,
  keysPresent,
  loadWorkspace,
  saveState,
  writeText,
} from '@simmer/actions';
import { loadDotEnv } from '../env.ts';
import { ensureWorktrees, repoRoot } from '../repo.ts';
import { c, CliError, heading, info, ok, warn } from '../ui.ts';

export interface PlanOptions {
  answer?: string[];
  yes?: boolean;
  maxStories?: number;
  dryRun?: boolean;
  /** Path to a recipe file; defaults to RECIPE.md at the repo root when no request is given. */
  recipe?: string;
  cwd?: string;
  fetchImpl?: typeof fetch;
  now?: number;
}

export function printScope(scope: ScopeTable): void {
  heading('Scope');
  info(c.green('Will build'));
  for (const s of scope.inScope) info(`  + ${s}`);
  info(c.yellow('Deferred'));
  for (const s of scope.deferred) info(`  ~ ${s}`);
  info(c.red('Never built'));
  for (const s of scope.neverBuilt) info(`  x ${s}`);
}

async function askQuestions(
  questions: string[],
  given: string[] | undefined,
  interactive: boolean,
): Promise<string[]> {
  if (given?.length) return given;
  if (!interactive || questions.length === 0) return [];
  heading('Three questions, asked once');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answers: string[] = [];
  try {
    for (const q of questions.slice(0, 3)) {
      const a = (await rl.question(`  ${q}\n  > `)).trim();
      if (a) answers.push(`${q} ${a}`);
    }
  } finally {
    rl.close();
  }
  return answers;
}

export async function runPlanCommand(request: string, opts: PlanOptions): Promise<void> {
  const now = opts.now ?? Date.now();
  const root = repoRoot(opts.cwd);
  loadDotEnv(root);
  let recipe: Recipe | null = null;
  if (!request.trim() || opts.recipe) {
    const file = resolve(root, opts.recipe ?? RECIPE_FILE);
    if (!existsSync(file)) {
      throw new CliError(
        `nothing to plan: give a request, or write ${RECIPE_FILE}.`,
        1,
        `${BRAND.bin} recipe     # writes a ${RECIPE_FILE} template to fill in`,
      );
    }
    const parsed = parseRecipe(readFileSync(file, 'utf8'));
    if (!parsed.recipe) {
      throw new CliError(
        `${relative(root, file)} cannot be used yet:\n  - ${parsed.problems.join('\n  - ')}`,
        1,
        `${BRAND.bin} recipe --check`,
      );
    }
    recipe = parsed.recipe;
    heading(`${BRAND.name} plan from ${relative(root, file)}`);
    for (const w of parsed.warnings) warn(w);
    if (parsed.unknown.length) info(c.dim(`ignored sections: ${parsed.unknown.join(', ')}`));
  } else heading(`${BRAND.name} plan`);
  const s = classifyRequest(recipe ? recipeText(recipe) : request);
  if (s.refused) throw new CliError(s.refused);
  if (recipe && s.brands.length) {
    recipe = mapRecipe(recipe, (t) => classifyRequest(t).rewritten);
    warn('brand names in the recipe were rewritten to generic ones');
  } else if (s.rewritten !== request) {
    warn(`rewritten to avoid brand names: "${s.rewritten}"`);
  }
  for (const n of s.notes) info(c.dim(n));
  if (recipe) request = recipeRequest(recipe);
  else request = s.rewritten;
  const scope = recipe ? recipeScope(recipe, scopeTable(s.category)) : scopeTable(s.category);
  printScope(scope);
  const answers = await askQuestions(
    scope.questions,
    opts.answer,
    process.stdin.isTTY === true && !opts.yes,
  );

  const p = ensureWorktrees(root, { create: !opts.dryRun });
  const ws = loadWorkspace(root, p.state, SHIPPED_REGISTRY);
  if (ws.stories && ws.stories.stories.some((x) => x.status === 'passed') && !opts.yes) {
    throw new CliError(
      `a plan with passing stories already exists on ${BRAND.stateBranch}. Re-planning replaces it; pass --yes to confirm.`,
    );
  }
  const messages = buildPlannerPrompt({
    request,
    scope,
    answers,
    maxStories: opts.maxStories,
    ...(recipe?.stack ? { stack: recipe.stack } : {}),
    ...(recipe ? { recipeNotes: recipePlannerNotes(recipe) } : {}),
  });
  const promptTokens = estimateTokens(messages.map((m) => m.content).join('\n'));
  const keys = keysPresent(ws.registry, process.env);
  if (keys.length === 0) {
    throw new CliError(
      `no provider key found in the environment. Export one (for example GROQ_API_KEY) or put it in ${root}/.env, which must stay out of git.`,
    );
  }

  let chosen: ModelRef | null = null;
  let maxOut = 0;
  const kindsList =
    ws.config.policy === 'free_only'
      ? [['free_api'] as const]
      : [['free_api'] as const, ['paid_api'] as const];
  const reasons: string[] = [];
  outer: for (const kinds of kindsList) {
    for (const out of [16_000, 8_000, 6_000]) {
      const r = route(
        ws.registry,
        ws.ledger,
        ws.config,
        {
          tier: 'planner',
          kinds: [...kinds],
          tokens: promptTokens + out,
          minStrength: 3,
          preferStrongest: true,
          keysPresent: keys,
        },
        now,
      );
      if (r.kind === 'go') {
        chosen = r.ref;
        maxOut = out;
        break outer;
      }
      reasons.push(...r.reasons);
    }
  }
  if (!chosen) {
    throw new CliError(
      `no planner model is available right now:\n  - ${[...new Set(reasons)].slice(0, 6).join('\n  - ')}\nRun \`${BRAND.bin} status\` to see when quota resets.`,
    );
  }
  info(c.dim(`planning with ${chosen.key} (prompt ~${promptTokens} tokens, up to ${maxOut} out)`));
  const key = process.env[chosen.provider.key_env ?? ''] ?? '';
  const res = await callModel({
    ref: chosen,
    messages,
    maxTokens: maxOut,
    key,
    ledger: ws.ledger,
    config: ws.config,
    night: 'plan',
    story: null,
    now,
    fetchImpl: opts.fetchImpl,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  });
  if (!res.refused && res.status > 0) {
    recordHttp(
      ws.ledger,
      { provider: chosen.provider, model: chosen.model },
      {
        status: res.status,
        headers: res.headers,
        body: res.body,
        tokensUsed: res.usage?.total ?? 0,
      },
      now,
      Math.random,
    );
  }
  if (!res.ok || !res.text) {
    if (!opts.dryRun)
      saveState(p.state, {
        stories: ws.stories,
        ledger: ws.ledger,
        state: ws.state,
        progress: ws.progress,
      });
    throw new CliError(
      `the planner call failed: ${res.refused ?? res.error ?? `HTTP ${res.status}`}. Try again later or with another provider key.`,
    );
  }
  const plan = parsePlan(res.text, opts.maxStories ?? 25);
  const cycle = findCycle(plan.stories);
  if (cycle) plan.problems.push(`stories depend on each other in a cycle: ${cycle.join(' -> ')}`);
  const missingTests = plan.stories.flatMap((st) =>
    st.acceptance
      .filter((t) => !plan.tests.has(t))
      .map((t) => `${st.id} names ${t} but no test file was written`),
  );
  plan.problems.push(...missingTests);
  if (plan.problems.length || plan.stories.length === 0) {
    throw new CliError(
      `the plan the model returned is not usable:\n  - ${plan.problems.slice(0, 10).join('\n  - ')}\nNothing was written. Run the command again; a different model may do better.`,
    );
  }

  for (const w of plan.warnings.slice(0, 8)) warn(w);
  heading(`${plan.stories.length} stories`);
  for (const st of plan.stories) {
    info(
      `${st.id}  ${st.size_class.padEnd(2)}  ${st.title}${st.depends_on.length ? c.dim(`  (after ${st.depends_on.join(', ')})`) : ''}`,
    );
  }
  if (opts.dryRun) {
    warn('dry run: nothing written');
    return;
  }

  const stories: Stories = { spec_hash: await specHash(plan.spec), stories: plan.stories };
  writeText(join(p.state, 'spec.md'), plan.spec.endsWith('\n') ? plan.spec : `${plan.spec}\n`);
  const state = ws.state.started_at ? ws.state : emptyState();
  state.kill_switch = {
    stopped: true,
    reason: `awaiting approval: review the plan, then run \`${BRAND.bin} start\``,
    at: new Date(now).toISOString(),
  };
  saveState(p.state, {
    stories,
    ledger: ws.ledger,
    state,
    progress: ws.progress || `# Progress\n\nLessons carried between iterations.\n`,
  });
  if (recipe?.notes) writeText(join(p.state, 'guide.md'), `${recipe.notes.trim()}\n`);
  commit(
    p.state,
    `plan: ${plan.stories.length} stories for "${(recipe?.title ?? request).slice(0, 60)}"`,
  );
  for (const [path, content] of plan.tests) writeText(join(p.work, path), content);
  commit(p.work, `acceptance tests (frozen) for ${plan.stories.length} stories`);
  ok(
    `wrote spec.md and stories.json on ${BRAND.stateBranch}, ${plan.tests.size} acceptance test files on ${BRAND.workBranch}`,
  );
  info(
    `Read the spec in .${BRAND.bin}/state/spec.md and the tests in .${BRAND.bin}/work/tests/acceptance/.`,
  );
  info(`Then run \`${BRAND.bin} eta\` for an estimate and \`${BRAND.bin} start\` to begin.`);
}
