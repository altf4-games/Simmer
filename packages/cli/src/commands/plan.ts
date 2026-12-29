import { createInterface } from 'node:readline';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  admit,
  BRAND,
  buildPlannerPrompt,
  buildScopingPrompt,
  mergeScope,
  parseScoping,
  SCOPING_MAX_TOKENS,
  type Scoping,
  type ScopingQuestion,
  scopingAnswers,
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
  problemFiles,
  replaceTestFile,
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
import { ensureWorktrees, localBase, repoRoot } from '../repo.ts';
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
  /** Injected in tests; real sleeps otherwise. */
  sleep?: (ms: number) => Promise<void>;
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
  questions: ScopingQuestion[],
  given: string[] | undefined,
  interactive: boolean,
): Promise<string[]> {
  if (given?.length) return given;
  if (!interactive || questions.length === 0) return [];
  heading(questions.length === 1 ? 'One question' : `${questions.length} questions, asked once`);
  // Read lines through the iterator: it keeps lines that arrive before their question is printed
  // (a paste, or the app answering quickly), and ends cleanly if input closes early.
  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const answers: string[] = [];
  try {
    for (const q of questions) {
      const def = q.suggestion ? c.dim(` [${q.suggestion}]`) : '';
      process.stdout.write(`  ${q.text}${def}\n  > `);
      const next = await lines.next();
      const a = next.done ? '' : String(next.value).trim();
      // Piped input is not echoed by a terminal; the app shows answers itself.
      if (!process.stdin.isTTY && process.env[`${BRAND.envPrefix}APP`] !== '1')
        process.stdout.write(`${a}\n`);
      answers.push(a);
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
  if (recipe) {
    if (s.brands.length) {
      recipe = mapRecipe(recipe, (t) => classifyRequest(t).rewritten);
      warn('brand names in the recipe were rewritten to generic ones');
    }
  } else if (s.rewritten !== request) {
    warn(`rewritten to avoid brand names: "${s.rewritten}"`);
  }
  for (const n of s.notes) info(c.dim(n));
  if (recipe) request = recipeRequest(recipe);
  else request = s.rewritten;
  const p = ensureWorktrees(root, { create: !opts.dryRun });
  const ws = loadWorkspace(root, p.state, SHIPPED_REGISTRY);
  if (ws.stories && ws.stories.stories.some((x) => x.status === 'passed') && !opts.yes) {
    throw new CliError(
      `a plan with passing stories already exists on ${BRAND.stateBranch}. Re-planning replaces it; pass --yes to confirm.`,
    );
  }
  const keys = keysPresent(ws.registry, process.env);
  if (keys.length === 0) {
    throw new CliError(
      `no provider key found in the environment. Export one (for example GROQ_API_KEY) or put it in ${root}/.env, which must stay out of git.`,
    );
  }

  // A recipe already says what to build. A one-line request is scoped by the model first, which
  // also writes the questions that matter for this project.
  let scope: ScopeTable = recipe
    ? recipeScope(recipe, scopeTable(s.category))
    : scopeTable(s.category);
  let questions: ScopingQuestion[] = [];
  if (!recipe) {
    const scoped = await scopeWithModel(ws, keys, request, now, opts.fetchImpl);
    if (scoped) {
      scope = mergeScope(scope, scoped);
      questions = scoped.questions;
    } else info(c.dim('could not scope this with a model right now; using the plain defaults'));
  }
  printScope(scope);
  const given = await askQuestions(
    questions,
    opts.answer,
    (process.stdin.isTTY === true || process.env[`${BRAND.envPrefix}ASK`] === '1') && !opts.yes,
  );
  const answers = questions.length ? scopingAnswers(questions, given) : given;

  const messages = buildPlannerPrompt({
    request,
    scope,
    answers,
    maxStories: opts.maxStories,
    ...(recipe?.stack ? { stack: recipe.stack } : {}),
    ...(recipe ? { recipeNotes: recipePlannerNotes(recipe) } : {}),
  });
  const promptTokens = estimateTokens(messages.map((m) => m.content).join('\n'));
  let chosen: ModelRef | null = null;
  let maxOut = 0;
  let clock = now;
  const kindsList =
    ws.config.policy === 'free_only'
      ? [['free_api'] as const]
      : [['free_api'] as const, ['paid_api'] as const];
  const reasons: string[] = [];
  // The scoping call may have used this minute's tokens: a short refill is worth waiting for.
  for (let round = 0; round < 2 && !chosen; round++) {
    let soonest = Infinity;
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
          clock,
        );
        if (r.kind === 'go') {
          chosen = r.ref;
          maxOut = out;
          break outer;
        }
        if (r.kind === 'wait') soonest = Math.min(soonest, r.until);
        reasons.push(...r.reasons);
      }
    }
    const ms = soonest - clock;
    if (chosen || round > 0 || ms > 120_000) break;
    info(c.dim(`waiting ${Math.ceil(ms / 1000)}s for the per-minute token limit to refill`));
    await (opts.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms + 1000);
    clock += ms + 1000;
  }
  if (!chosen) {
    throw new CliError(
      `no planner model is available right now:\n  - ${[...new Set(reasons)].slice(0, 6).join('\n  - ')}\nRun \`${BRAND.bin} status\` to see when quota resets.`,
    );
  }
  info(c.dim(`planning with ${chosen.key} (prompt ~${promptTokens} tokens, up to ${maxOut} out)`));
  const key = process.env[chosen.provider.key_env ?? ''] ?? '';
  const ref = chosen;
  const ask = async (msgs: typeof messages, maxTokens = maxOut) => {
    const now = clock;
    const res = await callModel({
      ref,
      messages: msgs,
      maxTokens,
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
        { provider: ref.provider, model: ref.model },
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
    return res.text;
  };
  const check = (text: string) => {
    const plan = parsePlan(text, opts.maxStories ?? 25);
    const cycle = findCycle(plan.stories);
    if (cycle) plan.problems.push(`stories depend on each other in a cycle: ${cycle.join(' -> ')}`);
    plan.problems.push(
      ...plan.stories.flatMap((st) =>
        st.acceptance
          .filter((t) => !plan.tests.has(t))
          .map((t) => `${st.id} names ${t} but no test file was written`),
      ),
    );
    if (plan.stories.length === 0 && !plan.problems.length)
      plan.problems.push('the plan has no stories');
    return plan;
  };
  // Weak models often get the format almost right; one repair round with the exact problems is
  // much cheaper than a fresh plan.
  let text = await ask(messages);
  let plan = check(text);
  const wait = async (tokens: number): Promise<boolean> => {
    const gate = admit(ws.ledger, { provider: ref.provider, model: ref.model }, { tokens }, clock);
    const ms = gate.ok ? 0 : gate.until ? gate.until - clock : Infinity;
    if (ms > 120_000) return false;
    if (ms > 0) {
      info(c.dim(`waiting ${Math.ceil(ms / 1000)}s for the per-minute token limit to refill`));
      await (opts.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms + 1000);
      clock += ms + 1000;
    }
    return true;
  };
  // Problems in one or two test files: ask for just those files again. A full repair resends the
  // whole answer and cannot fit a free tier's per-minute token limit (Groq: 8K).
  const files = plan.problems.length ? problemFiles(plan.problems, [...plan.tests.keys()]) : null;
  // Missing files (the model stopped early) each cost one small call; up to 8 is still far cheaper
  // than a fresh plan, and `wait` stops the round if the token window would take too long.
  if (files && files.length <= 8) {
    warn(
      `${files.length === 1 ? 'one test file' : `${files.length} test files`} in the plan cannot be used (${plan.problems[0]}); asking for ${files.length === 1 ? 'it' : 'them'} again`,
    );
    for (const f of files) {
      const old = plan.tests.get(f) ?? '';
      const why = plan.problems.filter((x) => x.includes(f) || x.includes(f.split('/').pop()!));
      const st = plan.stories.find((s) => s.acceptance.includes(f));
      const forStory = st ? `Story ${st.id}: ${st.title}. ${st.description}`.trim() : '';
      const msgs = [
        messages[0]!,
        {
          role: 'user' as const,
          content: plan.tests.has(f)
            ? `This acceptance test from your plan cannot be used:\n- ${why.join('\n- ')}\nRewrite the whole file so it tests the same behaviour without the problem. Answer with exactly one block:\nNEW FILE: ${f}\n<<<<<<< CONTENT\n...\n>>>>>>> END\n\nThe file was:\n${old.slice(0, 6000)}`
            : `Your plan names the acceptance test ${f} but did not write it. ${forStory}\nWrite that test file now, following the rules above. Answer with exactly one block:\nNEW FILE: ${f}\n<<<<<<< CONTENT\n...\n>>>>>>> END`,
        },
      ];
      const fileOut = 2500;
      if (!(await wait(Math.ceil((messages[0]!.content.length + old.length) / 3) + 200 + fileOut)))
        break;
      const answer = await ask(msgs, fileOut);
      const m = new RegExp(`<<<<<<< CONTENT\\n([\\s\\S]*?)\\n>>>>>>> (?:END|REPLACE)`).exec(answer);
      if (m) text = replaceTestFile(text, f, m[1]!);
    }
    plan = check(text);
  }
  // The first answer used most of a per-minute token window; wait (briefly) for it to refill.
  const need = { tokens: promptTokens + Math.min(12_000, text.length / 3) + maxOut };
  const gate = admit(ws.ledger, { provider: ref.provider, model: ref.model }, need, clock);
  const waitMs = gate.ok ? 0 : gate.until ? gate.until - clock : Infinity;
  if (plan.problems.length && waitMs <= 120_000) {
    warn(`the first plan was not usable (${plan.problems[0]}); asking the model to fix it`);
    if (waitMs > 0) {
      info(c.dim(`waiting ${Math.ceil(waitMs / 1000)}s for the per-minute token limit to refill`));
      await (opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(waitMs + 1000);
      clock += waitMs + 1000;
    }
    text = await ask([
      ...messages,
      { role: 'assistant', content: text.slice(0, 12_000) },
      {
        role: 'user',
        content: `That answer cannot be used:\n- ${[...new Set(plan.problems)].slice(0, 10).join('\n- ')}\nAnswer again with the complete plan in exactly the two-part format: the json block with "spec" and a "stories" array, then one NEW FILE block per acceptance test.`,
      },
    ]);
    plan = check(text);
  }
  if (plan.problems.length) {
    const raw = join(localBase(p.root), 'plan-response.txt');
    writeText(raw, text);
    throw new CliError(
      `the plan the model returned is not usable:\n  - ${[...new Set(plan.problems)].slice(0, 10).join('\n  - ')}\nNothing was written. The raw answer is in ${relative(p.root, raw)}. Run the command again; a different model may do better.`,
    );
  }

  for (const w of plan.warnings.slice(0, 8)) warn(w);
  heading(plan.stories.length === 1 ? '1 story' : `${plan.stories.length} stories`);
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
  // A new plan starts its own counters and caps; only the open pull request carries over.
  const state = { ...emptyState(), pr_url: ws.state.pr_url };
  state.kill_switch = {
    stopped: true,
    reason: `awaiting approval: review the plan, then run \`${BRAND.bin} start\``,
    at: new Date(now).toISOString(),
  };
  saveState(p.state, {
    stories,
    ledger: ws.ledger,
    state,
    progress: `# Progress\n\nLessons carried between iterations.\n`,
  });
  if (recipe?.notes) writeText(join(p.state, 'guide.md'), `${recipe.notes.trim()}\n`);
  else rmSync(join(p.state, 'guide.md'), { force: true });
  commit(
    p.state,
    `plan: ${plan.stories.length} stories for "${(recipe?.title ?? request).slice(0, 60)}"`,
  );
  // A new plan replaces the old one's tests: leftovers would sit next to the new ones, confuse the
  // model, and fail anyone's `npm test` (seen live: 22 test files for a 10-story plan).
  for (const path of staleTests(p.work, new Set(plan.tests.keys()))) rmSync(join(p.work, path));
  for (const [path, content] of plan.tests) writeText(join(p.work, path), content);
  commit(p.work, `acceptance tests (frozen) for ${plan.stories.length} stories`);
  ok(
    `wrote spec.md and stories.json on ${BRAND.stateBranch}, ${plan.tests.size} acceptance test ${plan.tests.size === 1 ? 'file' : 'files'} on ${BRAND.workBranch}`,
  );
  info(
    `Read the spec in ${BRAND.localDir}/state/spec.md and the tests in ${BRAND.localDir}/work/tests/acceptance/.`,
  );
  if (process.env[`${BRAND.envPrefix}APP`] === '1')
    info(`Type ${c.cyan('/start')} to approve it, then ${c.cyan('/run')} to build it here.`);
  else
    info(
      `Then run \`${BRAND.bin} eta\` for an estimate and \`${BRAND.bin} start\` to begin (on this machine: \`${BRAND.bin} start --no-dispatch\`, then \`${BRAND.bin} run --local\`).`,
    );
}

/** One short call for the scope and the questions; null on any failure (the caller falls back). */
async function scopeWithModel(
  ws: ReturnType<typeof loadWorkspace>,
  keys: string[],
  request: string,
  now: number,
  fetchImpl: PlanOptions['fetchImpl'],
): Promise<Scoping | null> {
  const messages = buildScopingPrompt(request);
  const tokens = estimateTokens(messages.map((m) => m.content).join('\n')) + SCOPING_MAX_TOKENS;
  const r = route(
    ws.registry,
    ws.ledger,
    ws.config,
    {
      tier: 'planner',
      kinds: ['free_api'],
      tokens,
      minStrength: 3,
      preferStrongest: true,
      keysPresent: keys,
    },
    now,
  );
  if (r.kind !== 'go') return null;
  info(c.dim(`scoping with ${r.ref.key}`));
  try {
    const res = await callModel({
      ref: r.ref,
      messages,
      maxTokens: SCOPING_MAX_TOKENS,
      key: process.env[r.ref.provider.key_env ?? ''] ?? '',
      ledger: ws.ledger,
      config: ws.config,
      night: 'plan',
      story: null,
      now,
      fetchImpl,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    });
    if (!res.refused && res.status > 0)
      recordHttp(
        ws.ledger,
        { provider: r.ref.provider, model: r.ref.model },
        {
          status: res.status,
          headers: res.headers,
          body: res.body,
          tokensUsed: res.usage?.total ?? 0,
        },
        now,
        Math.random,
      );
    return res.ok && res.text ? parseScoping(res.text) : null;
  } catch {
    return null;
  }
}

/** Acceptance test files in the work tree that the new plan does not have. */
export function staleTests(work: string, keep: Set<string>): string[] {
  const dir = join(work, 'tests/acceptance');
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .filter((d) => d.isFile())
    .map((d) => relative(work, join(d.parentPath, d.name)).split('\\').join('/'))
    .filter((f) => !keep.has(f));
}
