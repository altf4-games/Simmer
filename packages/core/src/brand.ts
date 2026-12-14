/**
 * Every user-visible brand string lives here so a rename is a one-file change.
 * Do not hard-code "simmer" anywhere else in source.
 */
export const BRAND = {
  /** Product name as shown in prose. */
  name: 'Simmer',
  /** CLI binary name. */
  bin: 'simmer',
  /** npm package name (`simmer` on npm is taken by an unrelated library). */
  npmPackage: 'simmer-cli',
  /** Dedicated state branch in the user's repo. */
  stateBranch: 'simmer/state',
  /** Branch the agent's work is committed to (PR source). */
  workBranch: 'simmer/work',
  /** Visible, gitignored folder with the local worktrees (work = the built code) and run files. */
  localDir: 'simmer-build',
  /** Where localDir used to be (hidden, so people could not find their code); moved on first use. */
  oldLocalDir: '.simmer',
  /** Directory in the user's repo holding config and the registry snapshot. */
  configDir: 'simmer',
  /** Prefix for environment variables Simmer reads. */
  envPrefix: 'SIMMER_',
  /** Prefix for workflow files written by `init`. */
  workflowPrefix: 'simmer-',
  /** Concurrency group used by every tick workflow. */
  concurrencyGroup: 'simmer-tick',
  /** Tagline used in docs and the landing page. */
  pitch:
    'Stop babysitting rate limits. Give it a task tonight; wake up to green tests and an honest account of what is not finished.',
} as const;

export type Brand = typeof BRAND;
