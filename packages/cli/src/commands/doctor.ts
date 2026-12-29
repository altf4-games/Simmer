import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BRAND,
  findLiveStripeKeys,
  registryWarnings,
  SHIPPED_REGISTRY,
  versionAtLeast,
} from '@simmer/core';
import { loadConfig, loadRegistry, namespaceAvailable } from '@simmer/actions';
import { PINS_JSON } from '../embedded.ts';
import { githubRepo, repoRoot } from '../repo.ts';
import { c, fail, heading, info, ok, warn } from '../ui.ts';

export interface DoctorResult {
  failures: number;
  warnings: number;
}

function run(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 20_000,
    }).trim();
  } catch {
    return null;
  }
}

/** Workflow `uses:` lines that are not pinned to a full 40-character commit SHA. */
export function unpinnedUses(workflow: string): string[] {
  const bad: string[] = [];
  for (const line of workflow.split('\n')) {
    const m = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(line);
    if (!m) continue;
    const ref = m[1]!;
    if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
    if (!/@[0-9a-f]{40}$/.test(ref)) bad.push(ref);
  }
  return bad;
}

/**
 * Checks a repo is ready for unattended runs. Network checks (gh) are best effort; everything
 * that can be checked locally fails loudly.
 */
export function runDoctor(opts: { cwd?: string; now?: number }): DoctorResult {
  const now = opts.now ?? Date.now();
  const root = repoRoot(opts.cwd);
  let failures = 0;
  let warnings = 0;
  const bad = (s: string) => {
    failures++;
    fail(s);
  };
  const meh = (s: string) => {
    warnings++;
    warn(s);
  };

  heading('Configuration');
  try {
    const cfg = loadConfig(root);
    ok(`${BRAND.configDir}/config.yml is valid (policy ${cfg.policy})`);
    if (cfg.claude.mode === 'actions')
      meh(
        'claude.mode is "actions": a subscription token sits in CI. Read docs/claude.md; mode A (API key) is safer.',
      );
    const reg = loadRegistry(root, SHIPPED_REGISTRY);
    ok(`provider registry loads (${reg.length} providers)`);
    // Name the provider (the bare messages did not say which one), and skip paid-model price notes
    // when the policy never routes to paid models.
    const names = new Map(reg.map((p) => [p.id, p.name]));
    for (const w of registryWarnings(reg, { now })) {
      if (cfg.policy === 'free_only' && /^price unknown/.test(w.message)) continue;
      meh(`${names.get(w.provider) ?? w.provider}${w.model ? ` ${w.model}` : ''}: ${w.message}`);
    }
  } catch (e) {
    bad((e as Error).message);
  }

  heading('Workflows');
  const wf = join(root, `.github/workflows/${BRAND.workflowPrefix}tick.yml`);
  if (!existsSync(wf))
    bad(`missing .github/workflows/${BRAND.workflowPrefix}tick.yml: run \`${BRAND.bin} init\``);
  else {
    const text = readFileSync(wf, 'utf8');
    const unpinned = unpinnedUses(text);
    if (unpinned.length) bad(`actions not pinned to a commit SHA: ${unpinned.join(', ')}`);
    else ok('every action is pinned to a commit SHA');
    const known = new Set(
      Object.values(
        (JSON.parse(PINS_JSON) as { actions: Record<string, { sha: string }> }).actions,
      ).map((p) => p.sha),
    );
    const stale = [...text.matchAll(/@([0-9a-f]{40})/g)]
      .map((m) => m[1]!)
      .filter((sha) => !known.has(sha));
    if (stale.length)
      meh(
        `workflow uses SHAs this ${BRAND.name} version does not know; re-run \`${BRAND.bin} init --force\` after upgrading`,
      );
    if (/TODO\(pin\)/.test(text)) bad('workflow contains TODO(pin)');
    if (findLiveStripeKeys(text).length) bad('workflow contains a live Stripe key');
  }

  heading('GitHub');
  const repo = githubRepo(root);
  if (!repo) meh('origin is not a GitHub remote; Actions mode needs one (local mode does not)');
  else if (run('gh', ['--version']) === null) meh('gh CLI not found; skipping GitHub checks');
  else {
    ok(`repository ${repo}`);
    const perms = run('gh', ['api', `repos/${repo}/actions/permissions/workflow`]);
    if (perms) {
      const p = JSON.parse(perms) as {
        default_workflow_permissions?: string;
        can_approve_pull_request_reviews?: boolean;
      };
      if (p.default_workflow_permissions === 'write')
        meh(
          'default workflow token permission is "write"; set it to "read" (Settings -> Actions -> General). The tick workflow raises permissions per job.',
        );
      else ok('default workflow token is read-only');
      if (p.can_approve_pull_request_reviews === false)
        meh(
          '"Allow GitHub Actions to create and approve pull requests" is off; the morning PR will not open (state still updates)',
        );
      else ok('Actions may open pull requests');
    } else meh('could not read Actions settings (needs admin access)');
    const secrets = run('gh', [
      'secret',
      'list',
      '--repo',
      repo,
      '--json',
      'name',
      '-q',
      '.[].name',
    ]);
    if (secrets !== null) {
      const names = secrets.split('\n').filter(Boolean);
      const reg = loadRegistry(root, SHIPPED_REGISTRY);
      const keyed = reg.filter((p) => p.key_env && names.includes(p.key_env)).map((p) => p.id);
      if (keyed.length) ok(`provider secrets set: ${keyed.join(', ')}`);
      else bad('no provider key secrets are set (for example `gh secret set GROQ_API_KEY`)');
      if (!names.some((n) => n.startsWith(BRAND.envPrefix)))
        meh(
          `no notification secret (${BRAND.envPrefix}PUSH_TOPIC, ${BRAND.envPrefix}NTFY_TOPIC or ${BRAND.envPrefix}DISCORD_WEBHOOK); the PR will be your only notification`,
        );
    }
    const def = run('gh', [
      'repo',
      'view',
      repo,
      '--json',
      'defaultBranchRef',
      '-q',
      '.defaultBranchRef.name',
    ]);
    if (def) {
      const prot = run('gh', ['api', `repos/${repo}/rules/branches/${def}`]);
      if (prot === null || prot === '[]')
        meh(
          `the default branch ${def} has no ruleset or protection; ${BRAND.name} never writes it, but protect it anyway`,
        );
      else ok(`default branch ${def} has rules`);
    }
  }

  heading('Claude Code (only for claude.mode local/actions)');
  const ver = run('claude', ['--version']);
  if (ver === null) info(c.dim('claude not installed; fine unless you enable claude.mode'));
  else {
    const v = /(\d+\.\d+\.\d+)/.exec(ver)?.[1];
    let min = '2.1.128';
    try {
      min = loadConfig(root).claude.min_version;
    } catch {
      /* config error already reported */
    }
    if (!v) meh(`could not read the claude version from "${ver.slice(0, 40)}"`);
    else if (!versionAtLeast(v, min))
      bad(
        `claude ${v} is older than ${min}, the minimum with the 2026 environment-leak fix (UNVERIFIED version; see docs/verified-facts.md)`,
      );
    else ok(`claude ${v} (minimum ${min})`);
  }

  heading('Sandbox');
  if (run('docker', ['info', '--format', '{{.ServerVersion}}']) !== null)
    ok('docker is available for local test sandboxing');
  else if (namespaceAvailable())
    ok('no docker, but Linux user namespaces work: local tests are sandboxed with those');
  else
    info(
      c.dim(
        'docker not available here: fine for Actions mode (tests run in Docker on the runner); local mode needs it',
      ),
    );

  console.log();
  if (failures) fail(`${failures} problem(s) to fix, ${warnings} warning(s)`);
  else ok(`ready (${warnings} warning(s))`);
  return { failures, warnings };
}
