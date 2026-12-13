import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND, scanForKeys } from '@simmer/core';
import { loadConfig, runGenerate, runPlan, runPrepare, runPublish, runTest } from '@simmer/actions';
import { CliError } from '../ui.ts';

/**
 * `simmer action <stage>`: the entry points the tick workflow calls, one per job. Each job only
 * gets the inputs its stage needs; see templates/workflows/simmer-tick.yml.
 */
export interface ActionArgs {
  config?: string;
  state?: string;
  work?: string;
  out: string;
  run?: string;
  repo?: string;
  defaultBranch?: string;
}

const need = (v: string | undefined, flag: string): string => {
  if (!v) throw new CliError(`--${flag} is required for this stage`);
  return v;
};

export async function runAction(
  stage: string,
  a: ActionArgs,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const now = Date.now();
  switch (stage) {
    case 'plan': {
      const d = runPlan({
        configDir: need(a.config, 'config'),
        stateDir: need(a.state, 'state'),
        outDir: a.out,
        env,
        now,
        runId: a.run ?? `local-${now}`,
      });
      console.log(
        `decision: ${d.kind}${d.story ? ` ${d.story}` : ''}${d.model ? ` on ${d.model}` : ''}${d.reason ? ` (${d.reason})` : ''}`,
      );
      return 0;
    }
    case 'generate': {
      const key = env[`${BRAND.envPrefix}LLM_KEY`] ?? '';
      const g = await runGenerate({
        configDir: need(a.config, 'config'),
        stateDir: need(a.state, 'state'),
        workDir: need(a.work, 'work'),
        outDir: a.out,
        key,
        now,
        env: { CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
      });
      console.log(
        `generate: HTTP ${g.status}${g.refused ? ` refused: ${g.refused}` : ''}${g.usage ? `, ${g.usage.input} in / ${g.usage.output} out` : ''}`,
      );
      return 0;
    }
    case 'prepare': {
      const p = await runPrepare({ workDir: need(a.work, 'work'), outDir: a.out, now });
      console.log(`prepare: ${p.verdict}${p.problems.length ? ` (${p.problems[0]})` : ''}`);
      return 0;
    }
    case 'test': {
      const t = runTest({
        configDir: need(a.config, 'config'),
        stateDir: need(a.state, 'state'),
        workDir: need(a.work, 'work'),
        outDir: a.out,
        env,
      });
      console.log(
        `test: ${t.ran ? (t.passed ? 'passed' : `failed (${t.failed_tests.length})`) : 'not run'}${t.sandboxed ? '' : ' [no sandbox]'}`,
      );
      return 0;
    }
    case 'publish': {
      const repo = need(a.repo, 'repo');
      const token = env.GITHUB_TOKEN ?? '';
      const r = await runPublish({
        configDir: need(a.config, 'config'),
        stateDir: need(a.state, 'state'),
        workDir: need(a.work, 'work'),
        outDir: a.out,
        now,
        github: token ? { token, repo } : null,
        defaultBranch: a.defaultBranch ?? 'main',
        pushRemote: true,
        keysPresent: (env[`${BRAND.envPrefix}KEYS_PRESENT`] ?? '').split(',').filter(Boolean),
        channels: {
          relayUrl: loadConfig(need(a.config, 'config')).notify.relay_url,
          pushTopic: env[`${BRAND.envPrefix}PUSH_TOPIC`] || null,
          ntfyTopic: env[`${BRAND.envPrefix}NTFY_TOPIC`] || null,
          ntfyServer: env[`${BRAND.envPrefix}NTFY_SERVER`] || undefined,
          discordWebhook: env[`${BRAND.envPrefix}DISCORD_WEBHOOK`] || null,
        },
        runUrl: env[`${BRAND.envPrefix}RUN_URL`],
      });
      console.log(
        `publish: ${r.summary}${r.continue ? '; next tick dispatched' : ''}${r.notified ? `; notified via ${r.notified}` : ''}`,
      );
      return 0;
    }
    case 'scan':
      return scanDir(a.out, env);
    default:
      throw new CliError(`unknown stage "${stage}" (plan, generate, prepare, test, publish, scan)`);
  }
}

/** Fail (exit 1) when any file in dir contains a key-shaped string or the job's own key. */
export function scanDir(dir: string, env: NodeJS.ProcessEnv = process.env): number {
  const known = [env[`${BRAND.envPrefix}LLM_KEY`]].filter((k): k is string => !!k && k.length >= 8);
  let hits = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isFile()) continue;
    for (const f of scanForKeys(readFileSync(p, 'utf8'), { knownSecrets: known })) {
      hits++;
      console.log(`key-shaped string in ${name}: ${f.kind} ${f.preview}`);
    }
  }
  if (hits) console.log('Refusing to upload: rotate the key if it is real.');
  return hits ? 1 : 0;
}
