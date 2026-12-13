import { decideTick, describeDecision, type Registry, SHIPPED_REGISTRY } from '@simmer/core';
import { artifactPath, Decision, nightOf } from '../artifacts.ts';
import { loadWorkspace, writeJson } from '../files.ts';

/**
 * Plan stage: no secrets, read-only. Decides what this tick does and writes decision.json.
 * The generate job reads only the NAME of the secret it needs from here.
 */
export interface PlanInput {
  configDir: string;
  stateDir: string;
  outDir: string;
  env: Record<string, string | undefined>;
  now: number;
  runId: string;
  registryText?: string;
}

/** Providers whose key secret is present (non-empty) in this job's environment. */
export function keysPresent(registry: Registry, env: Record<string, string | undefined>): string[] {
  return registry.filter((p) => p.key_env !== null && !!env[p.key_env]).map((p) => p.id);
}

export function runPlan(input: PlanInput): Decision {
  const ws = loadWorkspace(input.configDir, input.stateDir, input.registryText ?? SHIPPED_REGISTRY);
  const night = nightOf(input.now, ws.config.schedule.timezone);
  const base = { run_id: input.runId, night, decided_at: new Date(input.now).toISOString() };
  let decision: Decision;
  if (!ws.stories) {
    decision = Decision.parse({
      ...base,
      kind: 'plan_needed',
      reason: 'no stories.json yet: run `simmer plan` and `simmer start`',
    });
  } else {
    // The plan job has no secrets; key presence is passed in as names by the workflow.
    const names = (input.env.SIMMER_KEYS_PRESENT ?? '').split(',').filter(Boolean);
    const present = names.length ? names : keysPresent(ws.registry, input.env);
    const d = decideTick({
      state: ws.state,
      stories: ws.stories.stories,
      ledger: ws.ledger,
      registry: ws.registry,
      config: ws.config,
      keysPresent: present,
      now: input.now,
    });
    decision = Decision.parse({
      ...base,
      kind: d.kind,
      reason: describeDecision(d),
      until: d.kind === 'sleep' ? new Date(d.until).toISOString() : null,
      story: 'story' in d ? d.story.id : null,
      model: d.kind === 'attempt' ? d.ref.key : null,
      provider_kind: d.kind === 'attempt' ? d.ref.provider.kind : null,
      key_env: d.kind === 'attempt' ? d.ref.provider.key_env : null,
      rung: d.kind === 'attempt' ? d.rung : null,
      max_output: d.kind === 'attempt' ? d.maxOutput : null,
      max_prompt: d.kind === 'attempt' ? d.maxPrompt : null,
      feed_failure: d.kind === 'attempt' ? d.feedFailure : false,
    });
  }
  writeJson(artifactPath(input.outDir, 'decision'), decision);
  return decision;
}
