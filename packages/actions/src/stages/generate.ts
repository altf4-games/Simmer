import { join } from 'node:path';
import {
  buildImplementerPrompt,
  findModel,
  redactKeys,
  scanForKeys,
  SHIPPED_REGISTRY,
} from '@simmer/core';
import { artifactPath, Decision, GenerateOut } from '../artifacts.ts';
import { loadWorkspace, readJson, readText, writeJson } from '../files.ts';
import { callModel } from '../proxy.ts';
import { repoFiles } from '../repoView.ts';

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

  const acceptance = story.acceptance.map((p) => ({
    path: p,
    content: readText(join(input.workDir, p)) ?? '(missing: the planner did not write this file)',
  }));
  const { list, files } = repoFiles(input.workDir, story);
  const last = [...story.attempts].reverse().find((a) => a.failure_excerpt);
  const prompt = buildImplementerPrompt({
    story,
    acceptance,
    fileList: list,
    files,
    lessons: ws.progress,
    failure: decision.feed_failure ? (last?.failure_excerpt ?? null) : null,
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
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.env?.CLOUDFLARE_ACCOUNT_ID ? { accountId: input.env.CLOUDFLARE_ACCOUNT_ID } : {}),
  });

  const result: GenerateOut = GenerateOut.parse({
    run_id: decision.run_id,
    story: story.id,
    model: ref.key,
    rung: decision.rung ?? 'first',
    refused: out.refused,
    status: out.status,
    headers: out.headers,
    body_excerpt: out.ok ? '' : out.body.slice(0, 1500),
    text: out.text,
    usage: out.usage,
    usd: out.usd,
    reservation: out.reservation,
    error: out.error,
    prompt_tokens: prompt.tokens,
    included_files: prompt.included,
    at: new Date(input.now).toISOString(),
  });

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
