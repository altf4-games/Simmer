import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  redactKeys,
  type Attempt,
  BRAND,
  checkCredits,
  dailyCapacity,
  estimate,
  etaPoint,
  findLiveStripeKeys,
  findModel,
  formatEstimate,
  nextProbeAt,
  MEDIA_EXTENSIONS,
  observations,
  paidTokenPrice,
  appendLesson,
  parseClaudeLimit,
  parseCredits,
  recordDailyRequestReadout,
  recordHttp,
  recordRefusedUntil,
  renderReport,
  scanForKeys,
  SHIPPED_REGISTRY,
  splitStory,
  spend,
  type State,
  type Story,
  validatePatch,
  velocity,
  velocityFile,
} from '@simmer/core';
import { artifactPath, Decision, GenerateOut, nightOf, PrepareOut, TestOut } from '../artifacts.ts';
import {
  loadWorkspace,
  readJson,
  readText,
  saveState,
  STATE_FILES,
  writeJson,
  writeText,
} from '../files.ts';
import { commit, listFiles, push } from '../git.ts';
import { dispatchTick, ensurePullRequest, type GitHubCtx } from '../github.ts';
import { type Channels, notify, type Notice } from '../notify.ts';
import { readRepoFile } from '../repoView.ts';

export interface PublishInput {
  configDir: string;
  stateDir: string;
  workDir: string;
  outDir: string;
  now: number;
  rng?: () => number;
  github?: GitHubCtx | null;
  defaultBranch?: string;
  channels?: Channels;
  fetchImpl?: typeof fetch;
  /** Push branches to origin (false in tests and dry runs). */
  pushRemote?: boolean;
  /** Called instead of the GitHub dispatch in local mode. */
  onContinue?: () => void;
  registryText?: string;
  runUrl?: string;
  /** Provider ids with a key configured (names only; publish never sees a key). */
  keysPresent?: string[];
}

export interface PublishResult {
  summary: string;
  continue: boolean;
  committed: string | null;
  notified: string | null;
  /** When the build should wake, if it is waiting. */
  wake: string | null;
}

function scanArtifacts(outDir: string): string[] {
  const hits: string[] = [];
  let names: string[];
  try {
    names = readdirSync(outDir);
  } catch {
    return hits;
  }
  for (const n of names) {
    const p = join(outDir, n);
    if (!statSync(p).isFile()) continue;
    for (const f of scanForKeys(readFileSync(p, 'utf8'))) hits.push(`${n}: ${f.kind} ${f.preview}`);
  }
  return hits;
}

function note(state: State, level: 'info' | 'warn' | 'action', text: string, now: number): void {
  state.notes.push({ at: new Date(now).toISOString(), level, text });
  if (state.notes.length > 200) state.notes.splice(0, state.notes.length - 200);
}

/**
 * Publish stage: the only job with write access; it holds no LLM key and never runs generated
 * code. It re-validates every path before writing and refuses any branch but its own two.
 */
export async function runPublish(input: PublishInput): Promise<PublishResult> {
  const rng = input.rng ?? Math.random;
  const ws = loadWorkspace(input.configDir, input.stateDir, input.registryText ?? SHIPPED_REGISTRY);
  const { config, state, ledger } = ws;
  const tz = config.schedule.timezone;
  const decision = readJson(artifactPath(input.outDir, 'decision'), Decision, () => {
    throw new Error('decision.json missing');
  });
  const night = nightOf(input.now, tz);
  const stories: Story[] = ws.stories?.stories ?? [];
  let progressMd = ws.progress;
  let committed: string | null = null;
  let cont = false;

  // Night bookkeeping.
  if (state.night_id !== night) {
    state.night_id = night;
    state.counters.ticks_tonight = 0;
    state.counters.claude_iterations_tonight = 0;
    state.counters.nights += 1;
  }
  state.counters.ticks_total += 1;
  state.counters.ticks_tonight += 1;
  state.last_tick_at = new Date(input.now).toISOString();
  state.started_at ??= state.last_tick_at;

  // 1. Key scan on everything the other jobs produced. A hit stops the chain.
  const leaks = scanArtifacts(input.outDir);
  if (leaks.length) {
    state.kill_switch = {
      stopped: true,
      reason: 'a key-shaped string appeared in a tick artifact',
      at: new Date(input.now).toISOString(),
    };
    note(
      state,
      'action',
      `Stopped: key-shaped string in artifacts (${leaks.join('; ')}). Rotate the affected key, then run \`${BRAND.bin} resume\`.`,
      input.now,
    );
    saveState(input.stateDir, { stories: ws.stories, ledger, state, progress: progressMd });
    const sha = commit(input.stateDir, `state: stop after key scanner hit (${decision.run_id})`);
    if (input.pushRemote) push(input.stateDir);
    const n = await sendOnce(input, state, night, 'leak', {
      title: `${BRAND.name} stopped`,
      body: 'A key-shaped string showed up in a build artifact. The run is stopped. Rotate the key and check the report.',
      urgency: 'high',
    });
    return {
      summary: 'stopped: key scanner hit',
      continue: false,
      committed: sha,
      notified: n,
      wake: null,
    };
  }

  let summary = decision.reason ?? decision.kind;
  const story = decision.story ? stories.find((s) => s.id === decision.story) : undefined;

  switch (decision.kind) {
    case 'attempt': {
      if (!story) throw new Error(`decision names unknown story ${decision.story}`);
      const r = await applyAttempt(input, ws, story, decision, rng);
      summary = r.summary;
      committed = r.commit;
      progressMd = r.lesson ? appendLesson(progressMd, r.lesson) : progressMd;
      cont = r.continue;
      break;
    }
    case 'split': {
      if (!story) break;
      const [a, b] = splitStory(story);
      story.status = 'split';
      const at = stories.indexOf(story);
      stories.splice(at + 1, 0, a, b);
      progressMd = appendLesson(
        progressMd,
        `${story.id} was split into ${a.id} and ${b.id} after the ladder failed.`,
      );
      cont = true;
      break;
    }
    case 'park': {
      if (!story) break;
      story.status = 'parked';
      story.park_reason = decision.reason?.replace(/^parking \S+: /, '') ?? 'parked';
      note(
        state,
        'action',
        `${story.id} ${story.title} was parked: ${story.park_reason}.`,
        input.now,
      );
      progressMd = appendLesson(progressMd, `${story.id} parked: ${story.park_reason}.`);
      cont = true;
      break;
    }
    case 'sleep':
      state.next_wake = decision.until;
      state.next_wake_reason = decision.reason;
      break;
    case 'blocked':
      state.next_wake = new Date(input.now + 6 * 3600_000).toISOString();
      state.next_wake_reason = decision.reason;
      note(state, 'action', decision.reason ?? 'blocked', input.now);
      break;
    case 'stopped':
    case 'done':
    case 'plan_needed':
      break;
  }
  if (
    decision.kind !== 'sleep' &&
    decision.kind !== 'blocked' &&
    state.next_wake &&
    Date.parse(state.next_wake) <= input.now
  ) {
    state.next_wake = null;
    state.next_wake_reason = null;
  }
  if (state.kill_switch.stopped) cont = false;

  // Tell the user once when spending stops paid work.
  let budgetAlert: string | null = null;
  const alertKey = `${night}:budget-note`;
  if (ledger.money.length && !state.notified[alertKey]) {
    const s = spend(ledger, night, null);
    const hit = (
      [
        ['tonight', s.night, config.budget.per_night_usd],
        ['in total', s.total, config.budget.total_usd],
      ] as const
    ).find(([, spent, cap]) => cap > 0 && spent >= cap * config.budget.stop_at_fraction);
    if (hit) {
      budgetAlert = `Spent $${hit[1].toFixed(2)} ${hit[0]}, ${Math.round((hit[1] / hit[2]) * 100)}% of the $${hit[2].toFixed(2)} cap. Paid calls are off; free models continue.`;
      state.notified[alertKey] = 'note';
      note(state, 'action', budgetAlert, input.now);
    }
  }

  // ETA after every tick.
  let etaLine = 'no estimate yet';
  if (ws.stories) {
    const v = velocity(observations(stories));
    const keys =
      input.keysPresent ?? ws.registry.filter((p) => p.key_env !== null).map((p) => p.id);
    const cap = dailyCapacity(
      ws.registry,
      ledger,
      config,
      keys,
      Math.max(2000, v.tokens.S.median / 2),
      8 * 60,
    );
    const e = estimate({
      stories,
      velocity: v,
      capacity: cap,
      config,
      now: input.now,
      paidUsdPerToken: paidTokenPrice(ws.registry, config, keys),
    });
    state.eta_history.push(etaPoint(e, input.now));
    if (state.eta_history.length > 500) state.eta_history.splice(1, state.eta_history.length - 500);
    etaLine = formatEstimate(e, tz);
    writeJson(
      join(input.stateDir, STATE_FILES.velocity),
      velocityFile(v, new Date(input.now).toISOString()),
    );
  }

  // PR and report.
  if (input.github && (committed || (decision.kind === 'done' && !state.pr_url))) {
    // The work is already pushed: a failure here must not lose this tick's state.
    const url = await ensurePullRequest(
      input.github,
      input.defaultBranch || 'main',
      `${BRAND.name}: ${ws.spec?.split('\n')[0]?.replace(/^#\s*/, '') ?? 'overnight build'}`,
      `Opened by ${BRAND.name}. The full report is on the \`${BRAND.stateBranch}\` branch in REPORT.md.\n\n${etaLine}`,
    ).catch(() => null);
    if (url) state.pr_url = url;
    else if (!state.notified[`${night}:pr`]) {
      state.notified[`${night}:pr`] = 'note';
      note(
        state,
        'action',
        `Could not open the pull request. In the repository's Settings > Actions > General, turn on "Allow GitHub Actions to create and approve pull requests". The code is safe on ${BRAND.workBranch}.`,
        input.now,
      );
    }
  }
  writeText(
    join(input.stateDir, STATE_FILES.report),
    renderReport({
      stories,
      ledger,
      state,
      night,
      now: new Date(input.now).toISOString(),
      etaLine,
      prUrl: state.pr_url,
      timezone: tz,
    }),
  );
  saveState(input.stateDir, { stories: ws.stories, ledger, state, progress: progressMd });
  commit(input.stateDir, `state: ${summary} (${decision.run_id})`);
  if (input.pushRemote) push(input.stateDir);

  // Notifications: once per night per kind.
  let notified: string | null = null;
  if (budgetAlert)
    notified = await sendOnce(input, state, night, 'budget', {
      title: `${BRAND.name}: money cap reached`,
      body: budgetAlert,
      url: state.pr_url ?? undefined,
      urgency: 'high',
    });
  const passed = stories.filter((s) => s.status === 'passed').length;
  const total = stories.filter((s) => s.status !== 'split').length;
  if (decision.kind === 'done') {
    notified = await sendOnce(input, state, night, 'done', {
      title: `${BRAND.name}: all done`,
      body: `${passed} of ${total} stories pass. Open the PR to review.`,
      url: state.pr_url ?? input.runUrl ?? undefined,
      urgency: 'high',
    });
  } else if (decision.kind === 'stopped' || decision.kind === 'blocked') {
    notified = await sendOnce(input, state, night, decision.kind, {
      title: `${BRAND.name} needs you`,
      body: decision.reason ?? decision.kind,
      url: state.pr_url ?? undefined,
      urgency: 'high',
    });
  } else if (
    decision.kind === 'sleep' &&
    decision.until &&
    Date.parse(decision.until) - input.now > 3600_000
  ) {
    notified = await sendOnce(input, state, night, 'sleep', {
      title: `${BRAND.name}: waiting for quota`,
      body: `${passed} of ${total} stories pass so far. ${decision.reason ?? ''}`.trim(),
      url: state.pr_url ?? undefined,
      urgency: 'low',
    });
  }
  if (notified) {
    saveState(input.stateDir, { stories: ws.stories, ledger, state, progress: progressMd });
    commit(input.stateDir, `state: notified ${notified}`);
    if (input.pushRemote) push(input.stateDir);
  }

  if (cont) {
    if (input.onContinue) input.onContinue();
    else if (input.github) {
      const sent = await dispatchTick(input.github, input.defaultBranch || 'main').catch(
        () => false,
      );
      if (!sent) {
        cont = false;
        summary += '; could not start the next tick, the schedule will';
        note(
          state,
          'warn',
          'GitHub did not accept the next tick; the scheduled run continues the build.',
          input.now,
        );
        saveState(input.stateDir, { stories: ws.stories, ledger, state, progress: progressMd });
        commit(input.stateDir, 'state: next tick not dispatched');
        if (input.pushRemote) push(input.stateDir);
      }
    }
  }
  return { summary, continue: cont, committed, notified, wake: state.next_wake };
}

async function sendOnce(
  input: PublishInput,
  state: State,
  night: string,
  kind: string,
  n: Notice,
): Promise<string | null> {
  const key = `${night}:${kind}`;
  if (state.notified[key]) return null;
  if (!input.channels) return null;
  const r = await notify({ ...n, topic: `${BRAND.bin}-${night}` }, input.channels, input.fetchImpl);
  state.notified[key] = r.delivered ?? 'failed';
  return r.delivered;
}

interface AttemptOutcome {
  summary: string;
  commit: string | null;
  lesson: string | null;
  continue: boolean;
}

async function applyAttempt(
  input: PublishInput,
  ws: ReturnType<typeof loadWorkspace>,
  story: Story,
  decision: Decision,
  rng: () => number,
): Promise<AttemptOutcome> {
  const { ledger, state, config } = ws;
  const gen = readJson(artifactPath(input.outDir, 'generate'), GenerateOut, () => null as never);
  const prep = readText(artifactPath(input.outDir, 'prepare'))
    ? readJson(artifactPath(input.outDir, 'prepare'), PrepareOut, () => null as never)
    : null;
  const test = readText(artifactPath(input.outDir, 'test'))
    ? readJson(artifactPath(input.outDir, 'test'), TestOut, () => null as never)
    : null;
  const ref = findModel(ws.registry, decision.model ?? '');
  story.status = 'in_progress';

  if (!gen) {
    note(
      state,
      'warn',
      `${story.id}: the generate job produced no output (it may have crashed); the tick is tried again in 15 minutes.`,
      input.now,
    );
    // Not at once: whatever broke the job would break it again, in a tight loop.
    state.next_wake = new Date(input.now + 15 * 60_000).toISOString();
    state.next_wake_reason = 'the generate job produced no output';
    return {
      summary: `${story.id}: no generate output`,
      commit: null,
      lesson: null,
      continue: false,
    };
  }

  // Ledger: every outcome teaches the ledger, whatever happened next. Status 0 is no answer at
  // all; a subscription limit is recorded below instead.
  let errorKind: NonNullable<Attempt['error_kind']> = 'rejected';
  if (ref && gen.refused_until) {
    errorKind = 'wait';
    recordRefusedUntil(
      ledger,
      { provider: ref.provider, model: ref.model },
      Date.parse(gen.refused_until),
      gen.refused ?? 'refused by the ledger',
      input.now,
    );
  }
  if (gen.limit_event) errorKind = 'wait';
  if (ref && !gen.refused && !gen.limit_event) {
    const r = recordHttp(
      ledger,
      { provider: ref.provider, model: ref.model },
      {
        status: gen.status,
        headers: gen.headers,
        body: gen.body_excerpt,
        tokensUsed: gen.usage?.total ?? 0,
      },
      input.now,
      rng,
    );
    const waits = ['rate_limited', 'transient', 'auth', 'tier_removed'].includes(r.outcome);
    // A model that times out, or a `claude` that will not start, may do so every time: those count
    // towards the story's caps, or it would be retried for ever.
    if (waits && !gen.timed_out && ref.provider.kind !== 'agent_subscription') errorKind = 'wait';
    if (r.newlyRemoved) note(state, 'action', r.message, input.now);
    if (r.outcome === 'auth' && !state.notified[`${decision.night}:auth:${ref.provider.id}`]) {
      state.notified[`${decision.night}:auth:${ref.provider.id}`] = 'note';
      note(state, 'action', r.message, input.now);
    }
  }
  // OpenRouter's free quota is one pool for the whole account.
  if (ref && gen.daily_requests)
    for (const model of ref.provider.models)
      recordDailyRequestReadout(
        ledger,
        { provider: ref.provider, model },
        gen.daily_requests,
        input.now,
      );
  if (gen.usd > 0 && gen.reservation && ref) {
    ledger.money.push({
      id: gen.reservation,
      at: gen.at,
      provider: ref.provider.id,
      model: ref.model.id,
      story: story.id,
      night: decision.night,
      usd: gen.usd,
      kind: 'actual',
    });
  }
  if (ref?.provider.kind === 'agent_subscription') state.counters.claude_iterations_tonight += 1;
  if (gen.limit_event) {
    const ev = parseClaudeLimit(gen.limit_event.text, input.now, config.schedule.timezone);
    // Unparseable reset: probe again in 15 to 30 minutes, with jitter (CLAUDE.md §5b).
    const until = ev?.resetAt ?? nextProbeAt(input.now, rng);
    if (ev?.scope === 'weekly')
      ledger.subscription.weekly_exhausted_until = new Date(until).toISOString();
    else ledger.subscription.session_exhausted_until = new Date(until).toISOString();
    ledger.subscription.last_limit_text = gen.limit_event.text.slice(0, 200);
  }

  const base: Omit<Attempt, 'result'> = {
    run: decision.run_id,
    model: gen.model,
    rung: (decision.rung ?? 'first') as Attempt['rung'],
    tokens_in: gen.usage?.input ?? (gen.status >= 200 && gen.status < 300 ? gen.prompt_tokens : 0),
    tokens_out: gen.usage?.output ?? 0,
    usd: gen.usd,
    tests_failed: [],
    failure_excerpt: null,
    error_kind: null,
    commit: null,
    at: new Date(input.now).toISOString(),
  };

  if (gen.refused || gen.status < 200 || gen.status >= 300) {
    // Not the model's fault: the attempt does not count against the ladder.
    story.attempts.push({
      ...base,
      result: 'error',
      error_kind: errorKind,
      failure_excerpt: (gen.refused ?? gen.error ?? `HTTP ${gen.status}`).slice(0, 500),
    });
    if (gen.refused?.startsWith('budget:')) {
      note(state, 'action', `Paid calls stopped: ${gen.refused}`, input.now);
    }
    return {
      summary: `${story.id}: model call did not complete (${gen.refused ?? `HTTP ${gen.status}`})`,
      commit: null,
      lesson: null,
      continue: true,
    };
  }
  state.counters.retries_total += 1;

  if (prep?.verdict === 'park') {
    const why = prep.problems[0] ?? 'no reason given';
    story.attempts.push({
      ...base,
      result: 'parked',
      failure_excerpt: `PARK: ${why}`.slice(0, 500),
    });
    note(state, 'info', `${story.id}: ${gen.model} says it cannot be done: ${why}`, input.now);
    return {
      summary: `${story.id}: the model asked to park it (${why})`,
      commit: null,
      lesson: `${story.id}: ${gen.model} answered PARK: ${why}`,
      continue: true,
    };
  }

  if (
    !prep ||
    prep.verdict === 'malformed' ||
    prep.verdict === 'blocked' ||
    prep.verdict === 'skipped'
  ) {
    const result: Attempt['result'] = prep?.verdict === 'blocked' ? 'blocked' : 'malformed';
    const problems = prep?.problems ?? ['prepare produced no output'];
    story.attempts.push({
      ...base,
      result,
      failure_excerpt: `Your previous answer was rejected:\n- ${problems.slice(0, 8).join('\n- ')}${
        result === 'malformed' && gen.text
          ? `\n\nIt began:\n${redactKeys(gen.text.trim()).slice(0, 600)}${gen.text.length > 600 ? '\n…' : ''}`
          : ''
      }`,
    });
    if (result === 'blocked')
      note(state, 'warn', `${story.id}: blocked edit from ${gen.model}: ${problems[0]}`, input.now);
    return {
      summary: `${story.id}: ${result} (${problems[0]})`,
      commit: null,
      lesson: `${story.id} attempt ${result}: ${problems[0]}`,
      continue: true,
    };
  }
  if (test?.flaky.length) {
    note(
      state,
      'warn',
      `flaky test${test.flaky.length === 1 ? '' : 's'} (failed, then passed on a rerun): ${test.flaky.slice(0, 3).join('; ')}`,
      input.now,
    );
  }
  if (!test || !test.passed) {
    story.attempts.push({
      ...base,
      result: 'fail',
      tests_failed: test?.failed_tests ?? [],
      failure_excerpt: test?.output_excerpt.slice(0, 4000) ?? 'tests did not run',
    });
    return {
      summary: `${story.id}: tests failed (${test?.failed_tests.length ?? 0})`,
      commit: null,
      lesson: `${story.id} failed with ${gen.model}: ${test?.failed_tests[0] ?? 'tests did not run'}`,
      continue: true,
    };
  }

  // Passed. Re-validate the edits against our own clean checkout before writing anything.
  const v = validatePatch(gen.text ?? '', readRepoFile(input.workDir));
  if (v.verdict !== 'ok') {
    story.attempts.push({
      ...base,
      result: 'blocked',
      failure_excerpt: v.problems.join('\n').slice(0, 2000),
    });
    note(
      state,
      'warn',
      `${story.id}: publish re-validation refused the patch: ${v.problems[0]}`,
      input.now,
    );
    return {
      summary: `${story.id}: refused at publish`,
      commit: null,
      lesson: null,
      continue: true,
    };
  }
  for (const [path, content] of v.changes) {
    if (content === null) continue;
    if (findLiveStripeKeys(content).length) {
      story.attempts.push({
        ...base,
        result: 'blocked',
        failure_excerpt: `live Stripe key in ${path}: only test mode is allowed`,
      });
      return {
        summary: `${story.id}: live Stripe key refused`,
        commit: null,
        lesson: null,
        continue: true,
      };
    }
  }
  const creditsBefore = readText(join(input.workDir, 'CREDITS.md'));
  for (const [path, content] of v.changes) {
    const abs = join(input.workDir, path);
    if (content === null) rmSync(abs, { force: true });
    else writeText(abs, content);
  }
  // Media this patch adds or changes, and media that already had a credit (which may not be
  // dropped). Images the user had before Simmer came are theirs to account for: demanding a row
  // for them failed every story in any repository with a logo.
  const credited = new Set(parseCredits(creditsBefore ?? '').map((r) => r.file));
  const media = listFiles(input.workDir).filter(
    (p) =>
      MEDIA_EXTENSIONS.test(p) &&
      !p.startsWith('node_modules/') &&
      (v.changes.has(p) || credited.has(p)),
  );
  const credits = checkCredits(media, readText(join(input.workDir, 'CREDITS.md')));
  if (credits.missing.length || credits.incomplete.length) {
    const why = [
      ...credits.missing.map((m) => `${m} is not listed in CREDITS.md`),
      ...credits.incomplete.map((i) => `${i.file}: ${i.problem}`),
    ];
    execFileSync('git', ['checkout', '--', '.'], { cwd: input.workDir });
    execFileSync('git', ['clean', '-fdq'], { cwd: input.workDir });
    story.attempts.push({
      ...base,
      result: 'fail',
      failure_excerpt: `Media attribution check failed:\n- ${why.join('\n- ')}`,
    });
    return {
      summary: `${story.id}: CREDITS.md check failed`,
      commit: null,
      lesson: `${story.id}: every media file needs a CREDITS.md row with licence and source URL`,
      continue: true,
    };
  }
  const sha = commit(
    input.workDir,
    `${story.id}: ${story.title}\n\nAcceptance: ${story.acceptance.join(', ')}\nModel: ${gen.model} (${decision.rung}), run ${decision.run_id}`,
  );
  if (input.pushRemote) push(input.workDir);
  story.attempts.push({ ...base, result: 'pass', commit: sha });
  story.status = 'passed';
  return {
    summary: `${story.id} passed with ${gen.model}`,
    commit: sha,
    lesson: `${story.id} passed with ${gen.model} after ${story.attempts.filter((a) => a.result !== 'error').length} attempt(s).`,
    continue: true,
  };
}
