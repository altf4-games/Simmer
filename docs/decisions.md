# Decisions

Dated, newest last. Each non-obvious choice, why, and what would make us revisit it.

## 2026-12-13: Toolchain versions

TypeScript 5.9 (not 7.x: typescript-eslint and vitest tooling are proven on 5.x), vitest 5,
eslint 10 with typescript-eslint 8, prettier 3, Node 22, pnpm 9. Revisit when typescript-eslint
documents TS 7 support.

## 2026-12-13: Runtime dependencies

| Package     | Why                                                                | Licence | Maintenance |
| ----------- | ------------------------------------------------------------------ | ------- | ----------- |
| `zod`       | Validate every user-editable file (CLAUDE.md requirement)          | MIT     | very active |
| `yaml`      | Parse `providers.yml` and `config.yml`; no dependencies of its own | ISC     | active      |
| `commander` | Small CLI argument parser                                          | MIT     | active      |

The CLI is bundled with esbuild into one file for publishing so users install one package with no
transitive install scripts.

## 2026-12-13: Local Docker not available on the build VM

The build VM has no sudo and no `newuidmap`, so neither Docker nor rootless Docker can be
installed. The network-less test container is exercised on GitHub-hosted runners instead (which is
the environment that matters). Locally the test stage falls back to running the command without a
container **only** when `SIMMER_UNSAFE_NO_SANDBOX=1` is set, and prints a warning; CI never sets it.

## 2026-12-13: How the CLI reaches the workflows

Workflows in the user's repo run `npx --yes simmer-cli@<exact version> action <stage>`. The version
is pinned by `init`, so a compromised later release cannot reach an existing install without a PR.
The action entrypoints live in `packages/actions` and are bundled into the CLI.

## 2026-12-13: Licence

MIT, for the widest reuse of the registry and the benchmark data.

## 2026-12-13: CI paused until Actions billing is fixed

GitHub refused every job on the private repo with "recent account payments have failed or your
spending limit needs to be increased". The repo owner must fix this in Billing; nothing in the repo
can. Until then `ci.yml` is manual-only (so each push does not produce a failed run and an email),
and all checks run locally before each push: `pnpm lint && pnpm typecheck && pnpm test &&
pnpm check:pins && pnpm scan:keys`. The Phase 0 hosted-runner checks (`phase0-docker`,
`phase0-chain`) are written and waiting; their results are still **unverified**.

## 2026-12-13: Estimator calibration result

On synthetic replays (a different "true" world per replay: tokens per attempt, spread, pass rate,
daily capacity and story count all drawn at random), the P80 finish contained the actual finish in
83% to 93% of 60 replays for each of five seeds, after 10 observed attempts. This meets the CLAUDE.md
§8 bar on synthetic data only. Real overnight runs must be replayed the same way once they exist;
every large miss becomes a fixture.
