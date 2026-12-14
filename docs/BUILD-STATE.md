# Build state

The first unattended build of 2026-12-13 finished, and so did the second pass (improvement night, ending 2026-12-14).

STATUS: DONE

## After launch (2026-12-14)

- [x] npm releases 0.1.0 to 0.1.4: the full-window app, model-written scoping questions, empty repos,
      builds that keep running in the background (`simmer stop` reaches them), fixes from live builds
- [x] Landing page on Vercel (auto-deploys from GitHub): navbar, hero, how it works, FAQ, footer
- [x] README rewritten as a project README with a quick start; `docs/getting-started.md` added
- [ ] A full overnight run on GitHub's hosted runners
- [ ] The public benchmark

## Improvement night plan (user asked for 2-4+ more hours; do not touch GitHub CI)

- [x] Research (deep-research): report in `reports/` (gitignored, local only)
- [x] CLI look and feel: zero-dependency TUI, dashboard, `simmer` with no args, live `watch`
- [x] QoL: `log`, `watch`, `story`, `retry`, `skip`, shell completion, `--json`
- [x] New features from research: RECIPE.md, PARK, test lint, special-casing check, flaky rerun, repo map
- [x] Real local build of the wordcount-cli recipe on Groq free tier (about 80 ticks; namespace sandbox).
      It found and fixed: mixed edit formats, apply_patch answers, tool calls returned as HTTP 400,
      empty answers from reasoning, OTPM 429s, a missing vite cache dir, .js/.ts duplicate modules
- [x] Landing page: 07:00 joins the night with the real `simmer status` output, a RECIPE.md section,
      and an honest account of the first real night
- [x] Suspect-test parking, regression feedback, in-night reset hint, live `run --local` view
- [x] Registry: Cerebras trial needs a card; Cloudflare's strong coding models are paid-only (sourced)
- [x] `./scripts/check.sh` green at the end (392 tests, pins OK, key scan clean)

## Morning summary (improvement night)

What changed, in the order you will notice it:

1. **`simmer` looks like a real tool now.** With no arguments it shows a dashboard (stories,
   quota bars from real headers, estimate, what needs you). `watch` is the same view, live.
   `run --local` shows a spinner line per tick and a countdown while quota refills. No new
   dependencies: the terminal UI is about 600 lines of our own code.
2. **RECIPE.md** is the project brief (what to build, done means, never build, stack, house rules).
   `simmer recipe --example wordcount-cli` writes one; `plan` reads it.
3. **A real build ran** on this machine with only the free Groq key: 81 ticks, 51 model calls,
   about 229K tokens, 3 of 7 stories passed. It found about ten bugs and gaps in Simmer (patch formats it could not read, a missing cache
   folder, a rate limit misread as a size limit, and more), all fixed and tested. One
   frozen test was simply wrong (it expected `hello.txt` for a full path); Simmer now spots that
   pattern and parks the story with "the test may be wrong" instead of burning more calls.
4. **Honesty checks**: models may answer `PARK: <why>`; tests that cannot fail are flagged at
   planning; patches that special-case test values are rejected; flaky tests are rerun once.
5. **Tests run without Docker** on Linux in an unprivileged namespace sandbox (no network, no
   secrets, read-only system). Docker is still preferred when present.

6. **A runaway test is contained.** A planner-written test ran `npm test` inside a test; vitest
   started itself without end and filled the machine's memory. The namespace sandbox now caps
   processes and has its own kill timer, and test lint sends such tests back to the planner.
   A re-run then planned cleanly, passed S01 and parked S02 because its frozen test expected 27
   characters for a 26-character string ("the test may be wrong"), which was correct.

Nothing was deployed and GitHub CI was not touched. The "Needs a person" list below still holds.
The research report is at `reports/Simmer CLI UX and features.md` (local only, gitignored).

## Built and tested

All of this passes `./scripts/check.sh` (lint, typecheck, 392 tests, action pins, key scan).

| Phase                | State                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Reality checks    | Workflows written (`phase0-docker.yml`, `phase0-chain.yml`). **Not run**: GitHub Actions is blocked on this account by billing. Header fixtures captured live for Groq, Gemini and OpenRouter. RFC 8291 worked example passes.                                            |
| 1. Ledger + registry | Done. Replaying captured headers gives correct `exhausted_until`; 402/403/404 classified as removed, never as rate limits.                                                                                                                                                |
| 2. Core loop         | Done. Five tick stages with end-to-end tests on real git repos: pass and checkpoint, blocked `.github` write, fail then retry with test output, 429 then sleep, kill switch, corrupted state file.                                                                        |
| 3. Safety split      | Done in the workflow template (actionlint clean) and in code: path allowlist, content scan, package gate, key scanner, SHA pins, 13 hostile fixtures. Docker isolation on hosted runners is unproven until Phase 0 runs.                                                  |
| 4. Scheduler         | `next_wake`, self-dispatch, staggered cron, kill switch. The external pinger Worker is not built (cut list item 4).                                                                                                                                                       |
| 4b. Paid + Claude    | Money gate with worst-case cost and 80% stop, adversarial tests. Anthropic adapter. Mode B (`simmer run --local` with the user's own `claude`) built and tested against a fake binary. Mode C not built (cut list item 1). Anthropic prices are left empty until checked. |
| 5. Estimator         | Monte Carlo over the ladder and reset epochs; P50/P80 with confidence label; synthetic calibration covers 82-93% of replays across five seeds.                                                                                                                            |
| 6. Notifications     | Relay Worker (D1, VAPID, RFC 8291 in Web Crypto, rate limits, push-host allowlist) with an opt-in page; ntfy and Discord fallbacks. Not deployed. Not tested on a real browser or phone.                                                                                  |
| 7. Scoping + legal   | Brand rewrite, refusals, scope tables, Stripe live-key guard, CREDITS.md check.                                                                                                                                                                                           |
| 8. Bake-off          | Runner and scoring rule built; one brief (`cli-wordcount`). No live bake-off run yet.                                                                                                                                                                                     |
| 9. Polish            | CLI (`init`, `doctor`, `plan`, `eta`, `start`, `status`, `report`, `stop`, `resume`, `run --local`, `registry`), README, threat model, configuration, Claude and registry docs, landing site.                                                                             |

Two live planner calls on Groq's free tier worked end to end and led to three fixes (scope creep, false precision in the estimate, key detection); see `docs/decisions.md`.

## Needs a person

In rough order:

1. ~~Fix GitHub Actions billing~~ **Done 2026-12-14**: the repo is public, so hosted Linux runners are free. `phase0-docker` and `phase0-chain` both passed on the first try; results in `docs/verified-facts.md`.
2. ~~Re-enable CI on push~~ **Done 2026-12-14.**
3. ~~Publish the CLI to npm~~ **Done 2026-12-14**: `simmer-cli@0.1.0` (https://www.npmjs.com/package/simmer-cli); `npx simmer-cli` works from a clean folder. The account uses security-key 2FA, so publish from a real terminal with `npm publish --auth-type=web` and open the link it prints. npm also left a placeholder version `0.0.0-stage` from its staging step; it is harmless, since `latest` points at 0.1.0.
4. ~~Deploy the landing site~~ **Done 2026-12-14**: https://simmer-cli.vercel.app (also simmer-sable.vercel.app). Vercel project `simmer`, connected to this repo with root directory `site`: every push to `main` deploys production, other branches get previews. simmer-app.com and simmer-app.vercel.app are taken; simmer-app.dev was free.
5. ~~Deploy the relay~~ **Skipped for now** (decided 2026-12-14): Discord notifications are enough. Set `SIMMER_DISCORD_WEBHOOK` as a repo secret.
6. **Run the bake-off** on a machine with Docker: `bench/README.md`.
7. Write the other two bake-off briefs (CRUD API, small web UI) and check Anthropic's prices into the registry if you want paid escalation.

## Facts still unverified

See the list at the end of CLAUDE.md and `docs/verified-facts.md`. The ones that matter first: Docker isolation on hosted runners, chain reliability, the Claude limit-message wording and time zone, and the push-service host list.
