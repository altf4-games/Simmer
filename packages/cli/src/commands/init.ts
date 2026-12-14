import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND, parseRegistry, SHIPPED_REGISTRY } from '@simmer/core';
import { TICK_WORKFLOW } from '../embedded.ts';
import { githubRepo, repoRoot } from '../repo.ts';
import { c, heading, info, ok, warn } from '../ui.ts';
import { VERSION } from '../version.ts';

/** GitHub expression that yields the comma-separated ids of providers whose secret is set. */
export function keysPresentExpr(registryText = SHIPPED_REGISTRY): string {
  const providers = parseRegistry(registryText).filter((p) => p.key_env !== null);
  const fmt = providers.map((_, i) => `{${i}}`).join(',');
  const args = providers.map((p) => `secrets.${p.key_env} != '' && '${p.id}' || ''`).join(', ');
  return `\${{ format('${fmt}', ${args}) }}`;
}

export function renderTickWorkflow(version: string, registryText = SHIPPED_REGISTRY): string {
  return TICK_WORKFLOW.replace(/\{\{SIMMER_VERSION\}\}/g, version).replace(
    /'\{\{KEYS_PRESENT_EXPR\}\}'/g,
    keysPresentExpr(registryText),
  );
}

export function renderConfig(opts: { privateCode: boolean; timezone: string }): string {
  return `# ${BRAND.name} configuration. Every value here has a safe default; see docs/configuration.md.

# Who pays. free_only never calls a paid API or a subscription.
#   free_only | free_first | paid_first | paid_only
policy: free_only

# When every free tier is exhausted: wait for resets, or pay (only if policy allows paid).
wait_vs_pay: wait

# Hard money caps, enforced in code before every paid call (never by prompting the model).
# Also set a monthly spend limit in each provider's console.
budget:
  per_attempt_usd: 0
  per_story_usd: 0
  per_night_usd: 0
  total_usd: 0

caps:
  max_attempts_per_story: 6
  max_tokens_per_story: 400000
  max_ticks_per_night: 80
  max_nights: 14

schedule:
  timezone: ${opts.timezone}
  night_starts: "22:00"
  stop_before: "07:00"

# true: never send the code to providers that may train on inputs (fewer free models).
# false (the default): every free tier you have a key for, OpenRouter included.
privacy:
  private_code: ${opts.privateCode}

# Claude Code on your subscription is off by default. See docs/claude.md before changing this.
claude:
  mode: "off"
`;
}

const PROVIDERS_OVERRIDE = `# Provider overrides. ${BRAND.name} ships a dated registry of free tiers and their limits; anything
# you put here replaces the built-in entry with the same id (whole entry), or adds a new provider.
# See \`${BRAND.bin} registry list\` for the built-in entries and docs/registry.md for the format.
[]
`;

function detectVisibility(root: string): 'public' | 'private' | null {
  const repo = githubRepo(root);
  if (!repo) return null;
  try {
    const out = execFileSync(
      'gh',
      ['repo', 'view', repo, '--json', 'visibility', '-q', '.visibility'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 },
    )
      .trim()
      .toLowerCase();
    return out === 'public' ? 'public' : out ? 'private' : null;
  } catch {
    return null;
  }
}

export interface InitOptions {
  visibility?: 'public' | 'private';
  timezone?: string;
  force?: boolean;
  cwd?: string;
}

export function runInit(opts: InitOptions): void {
  const root = repoRoot(opts.cwd);
  const visibility = opts.visibility ?? detectVisibility(root) ?? 'private';
  const tz = opts.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  heading(`${BRAND.name} init`);

  const wfDir = join(root, '.github/workflows');
  const wfPath = join(wfDir, `${BRAND.workflowPrefix}tick.yml`);
  if (existsSync(wfPath) && !opts.force) {
    warn(`${wfPath} exists; leaving it alone (use --force to rewrite it)`);
  } else {
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(wfPath, renderTickWorkflow(VERSION));
    ok(`wrote .github/workflows/${BRAND.workflowPrefix}tick.yml (actions pinned to commit SHAs)`);
  }

  const cfgDir = join(root, BRAND.configDir);
  mkdirSync(cfgDir, { recursive: true });
  const cfg = join(cfgDir, 'config.yml');
  if (existsSync(cfg) && !opts.force)
    warn(`${BRAND.configDir}/config.yml exists; leaving it alone`);
  else {
    writeFileSync(cfg, renderConfig({ privateCode: false, timezone: tz }));
    ok(
      `wrote ${BRAND.configDir}/config.yml (policy: free_only, private_code: false, timezone: ${tz})`,
    );
  }
  const prov = join(cfgDir, 'providers.yml');
  if (!existsSync(prov)) {
    writeFileSync(prov, PROVIDERS_OVERRIDE);
    ok(`wrote ${BRAND.configDir}/providers.yml (empty override file)`);
  }
  const gi = join(root, '.gitignore');
  const line = `${BRAND.localDir}/`;
  if (!existsSync(gi) || !readFileSync(gi, 'utf8').split('\n').includes(line)) {
    appendFileSync(gi, `${existsSync(gi) ? '\n' : ''}# ${BRAND.name} local worktrees\n${line}\n`);
    ok(`added ${line} to .gitignore`);
  }

  heading('Before the first night');
  info(
    `1. Add one key per provider as a repo secret. Use a key made just for ${BRAND.name}, so a leak is bounded:`,
  );
  for (const p of parseRegistry(SHIPPED_REGISTRY).filter(
    (x) => x.kind === 'free_api' && x.routable && x.key_env,
  )) {
    info(`     gh secret set ${p.key_env}    ${c.dim(`# ${p.name}`)}`);
  }
  info('2. Settings -> Actions -> General: allow GitHub Actions to create pull requests.');
  info(
    `3. Protect your default branch. ${BRAND.name} only ever writes ${BRAND.stateBranch} and ${BRAND.workBranch}.`,
  );
  info(`4. Run \`${BRAND.bin} doctor\`, then \`${BRAND.bin} plan "what you want built"\`.`);

  heading('Runner minutes');
  if (visibility === 'public') {
    info('Public repo: standard GitHub-hosted runners are free.');
  } else {
    info('Private repo on the Free plan: about 2,000 Linux minutes a month are included.');
    info(
      'If a tick takes about 3 minutes (an assumption; Simmer measures it), that is about 600 ticks a month.',
    );
    info('Each tick is one story attempt. Simmer stops at the caps in simmer/config.yml.');
  }
  // Off by default, so every free tier with a key is used (OpenRouter's free models among them).
  warn(
    `privacy.private_code is false: free tiers that may train on inputs (OpenRouter routes, Gemini's free tier) can see this code. For code you want to keep private, set it to true in ${BRAND.configDir}/config.yml.`,
  );
}
