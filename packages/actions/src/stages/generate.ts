import { join } from 'node:path';
import {
  buildImplementerPrompt,
  importHints,
  repoMap,
  findModel,
  redactKeys,
  scanForKeys,
  SHIPPED_REGISTRY,
  type Story,
} from '@simmer/core';
import { artifactPath, Decision, GenerateOut } from '../artifacts.ts';
import { runClaudeLocal } from '../claudeLocal.ts';
import { loadWorkspace, readJson, readText, writeJson } from '../files.ts';
import { callModel, readDailyRequests } from '../proxy.ts';
import { repoFiles } from '../repoView.ts';

const CALL_TIMEOUT_MS = 240_000;

/**
 * Generate stage. Holds exactly one LLM key (in SIMMER_LLM_KEY), has a read-only checkout and no
 * way to execute anything it receives. Output is a text artifact: the model's edit blocks plus
 * usage and rate-limit headers for the ledger.
 */
export interface GenerateInput {
  configDir: string;
  stateDir: string;
  workDir: string;
  outDir: string;
  key: string;
  now: number;
  fetchImpl?: typeof fetch;
  registryText?: string;
  /** Non-secret environment (e.g. CLOUDFLARE_ACCOUNT_ID for URL substitution). */
  env?: Record<string, string | undefined>;
  /** Substitute for the Claude Code runner (tests). */
  runClaude?: typeof runClaudeLocal;
}

export async function runGenerate(input: GenerateInput): Promise<GenerateOut> {
  const decision = readJson(artifactPath(input.outDir, 'decision'), Decision, () => {
    throw new Error('decision.json missing: the plan job must run first');
  });
  if (decision.kind !== 'attempt' || !decision.story || !decision.model) {
    throw new Error(`nothing to generate (decision: ${decision.kind})`);
  }
  const ws = loadWorkspace(input.configDir, input.stateDir, input.registryText ?? SHIPPED_REGISTRY);
  const story = ws.stories?.stories.find((s) => s.id === decision.story);
  const ref = findModel(ws.registry, decision.model);
  if (!story || !ref) throw new Error(`unknown story ${decision.story} or model ${decision.model}`);

  if (ref.provider.kind === 'agent_subscription') {
    return writeOut(input, claudeAttempt(input, ws, story, decision, ref.model.id));
  }

  const acceptance = story.acceptance.map((p) => ({
    path: p,
    content: readText(join(input.workDir, p)) ?? '(missing: the planner did not write this file)',
  }));
  const { list, files: repo } = repoFiles(input.workDir, story);
  // Earlier stories' tests run too (regression). Show them when they fit, after the code.
  const regression = (ws.stories?.stories ?? [])
    .filter((x) => x.status === 'passed' && x.id !== story.id)
    .flatMap((x) => x.acceptance)
    .filter((p) => !story.acceptance.includes(p));
  const files = [
    ...repo.filter((f) => !regression.includes(f.path)),
    ...regression.flatMap((p) => {
      const content = readText(join(input.workDir, p));
      return content === undefined ? [] : [{ path: p, content, priority: -1 }];
    }),
  ];
  const last = [...story.attempts].reverse().find((a) => a.failure_excerpt);
  const prompt = buildImplementerPrompt({
    story,
    acceptance,
    fileList: list,
    files,
    lessons: ws.progress,
    guide: ws.guide ?? null,
    failure: decision.feed_failure
      ? last?.result === 'parked'
        ? `Another model looked at this story and answered ${last.failure_excerpt ?? 'PARK'}. Check that yourself. If you agree, answer PARK: <why> too. If it can be done without special-casing the tests, implement it.`
        : last?.failure_excerpt
          ? [
              ...regressionNote(last.tests_failed, story.acceptance),
              last.failure_excerpt,
              ...importHints(last.failure_excerpt, list),
            ].join('\n\n')
          : null
      : null,
    repoMap: repoMap(repo),
    maxPromptTokens: decision.max_prompt ?? 4000,
    secrets: [input.key],
  });

  const out = await callModel({
    ref,
    messages: prompt.messages,
    maxTokens: decision.max_output ?? 2000,
    key: input.key,
    ledger: ws.ledger,
    config: ws.config,
    night: decision.night,
    story: story.id,
    now: input.now,
    timeoutMs: Math.min(CALL_TIMEOUT_MS, ws.config.caps.max_tick_minutes * 60_000),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.env?.CLOUDFLARE_ACCOUNT_ID ? { accountId: input.env.CLOUDFLARE_ACCOUNT_ID } : {}),
  });

  const daily =
    !out.refused && ref.provider.signals.usage_endpoint === 'openrouter_key'
      ? await readDailyRequests(ref.provider.base_url ?? '', input.key, input.fetchImpl)
      : null;

  const result: GenerateOut = GenerateOut.parse({
    run_id: decision.run_id,
    story: story.id,
    model: ref.key,
    rung: decision.rung ?? 'first',
    refused: out.refused,
    refused_until: out.refusedUntil === null ? null : new Date(out.refusedUntil).toISOString(),
    timed_out: out.timedOut,
    daily_requests: daily,
    status: out.status,
    headers: out.headers,
    body_excerpt: out.ok ? '' : out.body.slice(0, 1500),
    text: out.text,
    usage: out.usage,
    max_output: decision.max_output ?? null,
    usd: out.usd,
    reservation: out.reservation,
    error: out.error,
    prompt_tokens: prompt.tokens,
    included_files: prompt.included,
    at: new Date(input.now).toISOString(),
  });

  return writeOut(input, result);
}

function writeOut(input: GenerateInput, result: GenerateOut): GenerateOut {
  // Last line of defence before the artifact leaves this job: never upload our own key.
  const serialized = JSON.stringify(result);
  if (scanForKeys(serialized, { knownSecrets: [input.key] }).length > 0) {
    const safe = {
      ...result,
      text: result.text ? redactKeys(result.text, { knownSecrets: [input.key] }) : null,
      body_excerpt: redactKeys(result.body_excerpt, { knownSecrets: [input.key] }),
    };
    writeJson(artifactPath(input.outDir, 'generate'), safe);
    return safe;
  }
  writeJson(artifactPath(input.outDir, 'generate'), result);
  return result;
}

/** Mode B: the user's own Claude Code, on their own machine. Never inside GitHub Actions. */
function claudeAttempt(
  input: GenerateInput,
  ws: ReturnType<typeof loadWorkspace>,
  story: Story,
  decision: Decision,
  model: string,
): GenerateOut {
  const base = {
    run_id: decision.run_id,
    story: story.id,
    model: decision.model ?? `claude-code/${model}`,
    rung: decision.rung ?? 'first',
    headers: {},
    body_excerpt: '',
    usage: null,
    usd: 0,
    reservation: null,
    prompt_tokens: 0,
    included_files: [],
    at: new Date(input.now).toISOString(),
  };
  if (input.env?.GITHUB_ACTIONS === 'true' || ws.config.claude.mode !== 'local') {
    return GenerateOut.parse({
      ...base,
      refused: 'claude.mode local runs only with `simmer run --local`',
      status: 0,
      text: null,
      error: null,
    });
  }
  const last = [...story.attempts].reverse().find((a) => a.failure_excerpt);
  const prompt = [
    `Implement this story in the current repository so that its acceptance tests pass.`,
    `Story ${story.id}: ${story.title}`,
    story.description ? `Details: ${story.description}` : '',
    `Acceptance tests (read them first; they are frozen and must not be changed): ${story.acceptance.join(', ')}`,
    `Rules: do not modify anything under tests/acceptance/, .github/, simmer/, or any dotfile. Do not edit lockfiles.`,
    `New npm packages go in package.json only; they are checked before install. Keep the change small.`,
    decision.feed_failure && last?.failure_excerpt
      ? `The previous attempt failed with:\n${last.failure_excerpt}`
      : '',
    ws.progress ? `Lessons from earlier stories:\n${ws.progress.slice(-3000)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const r = (input.runClaude ?? runClaudeLocal)({
    workDir: input.workDir,
    prompt,
    model,
    minVersion: ws.config.claude.min_version,
    timezone: ws.config.schedule.timezone,
    now: input.now,
    timeoutMs: ws.config.caps.max_tick_minutes * 60_000,
  });
  if (!r.ok) {
    return GenerateOut.parse({
      ...base,
      refused: null,
      status: 0,
      text: null,
      error: r.error,
      limit_event: r.limit,
    });
  }
  const note = r.unrepresentable.length
    ? `\n(Skipped files containing edit markers: ${r.unrepresentable.join(', ')})`
    : '';
  return GenerateOut.parse({
    ...base,
    refused: null,
    status: 200,
    text: r.text + note,
    error: null,
    included_files: r.changed,
  });
}

/**
 * Tests from earlier stories that the last attempt broke. In the first live run models kept
 * breaking S01's skeleton test while working on later stories, and the bare failure did not say
 * that it was a regression.
 */
export function regressionNote(failed: string[], acceptance: string[]): string[] {
  const broken = failed.filter((t) => !acceptance.some((a) => t.startsWith(a)));
  if (!broken.length) return [];
  return [
    `Your last change broke ${broken.length === 1 ? 'a test' : `${broken.length} tests`} from earlier stories that passed before it:\n${broken
      .slice(0, 8)
      .map((t) => `- ${t}`)
      .join('\n')}\nKeep those passing: change the new code, not what they rely on.`,
  ];
}
