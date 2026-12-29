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

## 2026-12-13: Lessons from two live planner calls

Two `simmer plan` calls against groq/openai/gpt-oss-120b (free tier, about 6K output tokens each)
for "a tiny todo list library with add, complete and filter":

- The first plan grew an HTTP API and a React UI, because the generic scope template listed
  accounts, admin and a UI, and the prompt named a full-stack default. The generic template now
  contains only "exactly what the request describes", and the planner is told to use only the parts
  of the stack the request needs. The second plan was four library-only stories.
- The pre-flight estimate gave a four-minute P50-P80 band under a "low confidence" label. Minutes
  per attempt and pass rates are now varied per Monte Carlo sample while unmeasured, so the band is
  as wide as the uncertainty. Synthetic calibration still covers 82-93% of replays across five seeds.
- `eta` counted the keys in the developer's shell instead of the repository's secrets. It now asks
  `gh secret list` first (names only) and says which source it used.

## 2026-12-13: Mode C (Claude subscription inside Actions) not built

CLAUDE.md puts it first on the cut list and rates it weakest on safety and highest on policy risk.
Mode A (API key) and mode B (`simmer run --local`) are built. Inside Actions the planner never
routes to a subscription, whatever `claude.mode` says.

## 2026-12-13: Landing site and relay runtime dependencies

- Site: react 19, react-dom 19 (MIT), vite 8 and @vitejs/plugin-react 6 (MIT, dev only),
  @fontsource-variable/archivo and @fontsource/ibm-plex-mono (OFL-1.1, self-hosted fonts, no
  third-party requests). The registry YAML is parsed at build time, so no YAML parser ships.
- Relay: no runtime dependencies beyond @simmer/core; it implements RFC 8291 and VAPID with Web
  Crypto. D1, not KV, for the reasons in CLAUDE.md section 9.
- Screenshots of the site were taken with Playwright in a scratch folder; it is not a project
  dependency.

## 2026-12-13: RECIPE.md as the project brief

A one-line request leaves too much to a weak planner; the live Groq plan of "a tiny todo library"
grew an API and a UI. `RECIPE.md` is a Markdown brief with loosely matched headings (only "What to
build" required). Its must-haves replace the generic scope, its "Done means" examples are passed to
the planner as test material, and it answers the scoping questions so `plan` asks none. The builder
notes go to `guide.md` on the state branch and into every implementer prompt, near the start, so
the prompt prefix is stable (Groq documents that cached prompt tokens do not count toward its rate
limits for gpt-oss models; whether that holds on the free tier is unverified). Notes are capped at
1,200 characters because a 2026 study of AGENTS.md-style files found LLM-written context files
lowered success and raised cost by over 20%. Named RECIPE.md to fit the product name; the filename
is the `RECIPE_FILE` constant.

## 2026-12-13: terminal UI without Ink

Research (reports/, not committed) found Ink 8 adds React and about 23 packages, and OpenTUI needs
Bun or Node 26. The dashboard needs boxes, meters, colour fallbacks and one redrawable region, so it
is about 600 lines in `packages/cli/src/tui/` with no dependency. Inline output (scrollback kept),
not fullscreen: Gemini CLI rolled back a fullscreen UI after complaints. NO_COLOR, FORCE_COLOR,
`SIMMER_ASCII=1`, and plain output when stdout is not a terminal (Actions logs).

## 2026-12-13: namespace sandbox when Docker is missing

Docker is the test sandbox in Actions, but many laptops (and this build VM) have no Docker and no
root. On Linux, unprivileged user, mount, network and PID namespaces give a usable second backend
with no install: the test command runs in a fresh root holding only read-only system directories,
the read-only Node install and dependencies, and the workspace. Home, other temp files, the parent
environment and the network are absent; a test proves a probe cannot read a file outside the
workspace, an inherited secret variable, or open a socket. It is weaker than Docker (no memory or
pid limits; system directories are readable), and is documented as such. Order: Docker, then
namespaces, then refuse unless SIMMER_UNSAFE_NO_SANDBOX=1. `SIMMER_SANDBOX=docker-only` disables
the namespace backend.

## 2026-12-13: park on a suspect test instead of splitting

In the first real local run, S03's frozen test passed a full temp path and expected only the file name; the models printed the path as given (as `wc` does) and every rung failed. Splitting would not have helped. When two different models fail the same single test with the same normalised assertion (temp paths and stack frames removed), the ladder now parks with "the test may be wrong" and `simmer story` explains how to fix it by hand. Crashes and import errors are excluded: those point at the code. A one-model repeat is not enough.

## 2026-12-14: targeted plan repair

A plan whose only problems are in individual test files (blocked content, a test that cannot fail) now gets just those files rewritten, one small call per file with 2,500 output tokens. The full repair round resends the whole answer plus room for a new one, which cannot fit Groq's free 8K tokens-per-minute limit, so in a live plan it never ran. Plan-wide problems (bad JSON, a dependency cycle) still use the full repair when it fits.

## 2026-12-14: gpt-oss quirks handled in code, not only in prompts

Live ticks showed gpt-oss answering in OpenAI's `apply_patch` format, sometimes as a tool call that Groq returns as HTTP 400 `tool_use_failed`, and spending a whole small output budget on reasoning. The edit parser accepts the apply_patch format under the same path rules; the proxy recovers a patch from a tool call; the registry sets `reasoning_effort: low` through an allowlisted `request_params` field (a user registry cannot add tools or change the model through it).

## 2026-12-14: the model writes the scoping questions

The three questions before a plan were a fixed list (stack, seed data, billing). For "a cookie clicker game" none of them mattered. `plan` now makes one short call first (`buildScopingPrompt`, at most 900 output tokens) that returns the in-scope, deferred and never-built lists and up to three questions with defaults, for this request. The answer is untrusted: it is validated with zod, stripped of escape and control characters before it reaches a terminal, and capped in length and count. The guarded never-built lines (live payments, brand names) are always added. If the call fails, the old template is used with no questions. A recipe skips the call: it already says what to build. Because the scoping call uses part of a per-minute token window (Groq: 8K TPM), the planner now waits up to two minutes for a refill instead of failing.

## 2026-12-14: the app takes the whole window

The first version of the app drew at the bottom of the normal screen, so scrolling the terminal left the app. It now uses the alternate screen (as Claude Code, vim and less do), keeps its own history and scrolls it with the mouse wheel (SGR mouse reports) or PgUp/PgDn. Mouse reporting means plain drag no longer selects text; Shift+drag does, in common terminals. Leaving, or any exit or SIGTERM/SIGHUP, restores the screen.

## 2026-12-14: lessons from a fresh-repo game build

A cookie clicker planned in a repository with no commits parked its first story and then sat in a 4-hour "waiting for quota" with most of the quota unused. Four fixes:

- **Untestable frozen test.** The skeleton test ran `npx vite build` and expected "Built in" (Vite prints "built in"). The planner prompt now says tests import code and never run builds, dev servers, npx or the test runner, and the test lint rejects tests that do, so the planner rewrites them.
- **Edits to files that do not exist yet.** Two of three attempts were rejected because the model used a SEARCH/REPLACE edit on `package.json` in an empty repository. A replace edit on a missing file now creates the file from the replacement; path rules still apply and the tests judge the result.
- **A blocked queue shown as a quota wait.** Publish stores a 6-hour wake time for a blocked queue so scheduled runs stay cheap. The tick now ignores a wake time whose reason is a blocked queue and looks at the queue again (no model call), and the dashboard says "Blocked: needs you".
- **Stop during a long wait.** A local quota wait now ends early when a stop is asked for.

## 2026-12-14: acceptance tests run through a harness config

A live build of a CSV tool parked its skeleton story three times. The planner's test demanded `vitest.config.ts` with `include: ['src/**/*.test.ts']`; a model that obeyed made vitest report "No test files found", because the acceptance tests live in `tests/acceptance/`. A project's own config must never decide whether the frozen tests run. When a vitest or vite config exists, the test stage now writes `.simmer-vitest.config.mts`, which imports the project's config, keeps everything it sets, and adds the acceptance tests to `include` (Vite bundles config files, so a TypeScript config imports fine). Test lint also rejects tests that check the runner's config or call synchronous functions on `fs/promises`, and prepare reports a missing vitest install in words the model can act on.

## 2026-12-14: landing page gets a navbar, a hero and a footer

The one-page night timeline stays, but it no longer opens the page. A sticky navbar, a hero with the install command and a real screenshot of the app, a five-step "how it works", the two ways to run it, safety cards, a FAQ and a footer with docs links come around it. Screenshots shown on the site are copies of `docs/screenshots/` in `site/public/shots/`, so the page has no external requests (the CSP allows only `'self'`).

## 2026-12-14: a UI plan always ends with "Open it in a browser"

A cookie clicker passed all ten stories, game logic and a tested React UI, and still had no `index.html` and no `npm run dev`: the planner never wrote that story. When a plan has a UI (a `.tsx` test, or tests that import React or Testing Library) and no test looks at `index.html`, Simmer appends one more story that depends on the UI stories. Its test is written by Simmer, not the planner, and only reads files: a `dev` script that runs Vite, the React plugin, an `index.html` with a root element and a module script, and an entry that calls `createRoot`. On the live repo the story passed on the second attempt, and the result built in the sandbox and ran in a browser.

## 2026-12-14: private_code defaults to false; the local folder is visible

At the owner's request. `private_code: true` left OpenRouter's free models unused, which on a free-only setup is most of the spare quota. The router rule is unchanged; only the default flipped, and `init` warns about it every time and says how to turn it on.

The local worktrees moved from the hidden `.simmer/` to `simmer-build/` (still gitignored), because people could not find their code in a dot folder. An existing `.simmer/` is moved on the first run, and `git worktree repair` relinks the worktrees; it is left alone while a build is running from it.

## 2026-12-14: the Docker sandbox always mounts an absolute path

The first real Actions run in a fresh repo failed every test: the workflow passes `--work work`, and Docker reads a relative `-v work:/work` as a named volume, not a folder. The `node_modules` mount errored out; without it the tests would have run on an empty volume. `dockerArgs` now resolves the workspace first. Local runs use the namespace sandbox, which is why only Actions hit this.

## 2026-12-14: diffs after FILE: are applied; double renders get cleanup()

A cookie clicker parked two stories in a row for reasons no model could fix by trying again. gpt-oss models answer with a no-op SEARCH block and then `@@` hunks; the hunks were dropped and unchanged code was tested. Hunks after a `FILE:` line are now read with the existing apply_patch parser; a diff with no file, or edits that change nothing, are malformed with a message. A planner test rendered `<App />` twice to simulate a reload, so every element existed twice; `cleanupBetweenRenders` adds `cleanup()` before each later render in a test. After a failure the router also prefers a model that has not tried the story.

## 2026-12-14: the test container is Debian, not Alpine

Dependencies are installed on the Ubuntu runner, then mounted read-only into the network-less test container. On `node:22-alpine` (musl) rollup's native module, which vitest needs, fails to load, so the first real Actions run could not test anything. The image is now `node:22-bookworm-slim` (glibc), and a test keeps the workflow's `docker pull` and the stage's image the same.

## 2026-12-29: waits are not attempts

Attempts with result `error` now carry `error_kind`. `wait` (a limit, an outage, a bad key, a removed model) never counts towards a story's caps; `rejected` (a request the provider will not take, a timeout, a `claude` that will not start) does, so nothing is retried for ever. Every failure also takes the model out of routing for a while: 15 minutes for a refused request, an hour for a rejected key, until the next UTC day for a possibly removed model, and a growing backoff for outages.

## 2026-12-29: unknown cost counts as the worst case

A paid call with no answer, or a 5xx without a usage readout, is recorded at its worst-case cost, because the provider may have billed it. 4xx, 503 and 529 count as $0. This can stop paid work early after a bad connection; the other way round a flaky network would get past the caps. Worst cases also assume 1.5 times the estimated input tokens, since Claude's newer tokenizer makes more tokens from the same text.

## 2026-12-29: the model may not change overrides, resolutions or workspaces

These `package.json` fields make npm install packages the dependency gate never sees. A patch that changes them is blocked, and dependencies added in any `package.json`, not only the root one, go through the gate.

## 2026-12-29: `stop_before` applies to the Claude subscription only

It was documented as stopping all new work but was never enforced. Its purpose is the user's own morning quota, which free API keys do not share, so free models keep going after it.

## 2026-12-29: the test run belongs to Simmer, not to the project

A red team pass got wrong code committed as passed in four ways: a vitest config that wrote its own results file, one that filtered out every test, a setup file that replaced `toBe`, and program code that did the same. This extends the 2026-12-14 rule that a project's config must not decide whether the frozen tests run. The harness config is now always used, from `.simmer-harness/`, and overrides every setting that selects or reports tests. A model-written config is accepted only if it declares settings with known plugins; anything the checker cannot read is refused, and the model is told why. This rejects some legitimate configs (inline Vite plugins, config that reads files), which costs an attempt and is the safer side to err on. It does not make the gate perfect, because the code and its tests share a process; `docs/threat-model.md` says so.

## 2026-12-29: a package with no stated licence is refused

Without a licence nobody has permission to use the code, so it parks the story like a copyleft package does. Provider addresses must also be `https://`, except on this machine, because the key is sent in a header.

## 2026-12-29: `tests` is a mount of its own, and namespaced code has no capabilities

Attacking the real sandboxes in CI found two ways to replace the frozen tests although they were mounted read-only. In either sandbox, code could rename the parent folder `tests` and create a new one; the parent is now bind-mounted on itself, which the kernel refuses to rename. In the namespace sandbox, code ran with every capability inside its namespace and could remount the folder writable; `setpriv` now drops them all before the command starts. `setpriv` is part of util-linux, like `unshare`, so it adds no new requirement on the usual distributions; where it is missing, tests fail to run instead of running unprotected.

## 2026-12-29: only media Simmer adds needs a CREDITS.md row

Publish checked every media file in the repository, so in a repository with one uncredited logo no story could ever pass, however good the code (found by rehearsing a run on this repository). It now checks media a story adds or changes, plus media that already had a row, so a credit cannot be dropped. Media the user had before is not reported as credited, only left alone.
