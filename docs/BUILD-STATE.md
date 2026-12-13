# Build state (unattended overnight build, started 2026-12-13)

This file lets any fresh session resume the build. Update it after each step.
A cron watchdog on the build VM (`~/.local/bin/simmer-build-watchdog.sh`) resumes the build after a
session limit and removes itself when this file says `STATUS: DONE`.

STATUS: IN PROGRESS

## Plan (in order)

- [x] Repo scaffold, toolchain, docs skeleton
- [x] Phase 0: reality-check workflows written (BLOCKED from running: Actions billing on the account), header captures done for Groq/Gemini/OpenRouter. RFC 8291 test comes with Phase 6.
- [x] Phase 1: registry schema + providers.yml, ledger (windows, classification). `doctor` comes with the CLI.
- [x] Phase 2: edit format, stories, ladder, router, adapters, prompt, tick planner, actions stages (plan/generate/prepare/test/publish) with e2e tests
- [ ] Phase 3: three-job workflow templates, path allowlist, key scanner, package gate, malicious fixtures
- [ ] Phase 4: scheduler (next_wake, chain dispatch, cron layers, pinger worker), kill switch
- [ ] Phase 4b: money budgets, policy, anthropic_api + claude_code_cli adapters, limit-text parser
- [x] Phase 5: estimator (calibration 83-93% on synthetic replays)
- [ ] Phase 6: notify-worker (VAPID, RFC 8291 in Web Crypto, D1, rate limits), ntfy/Discord fallbacks
- [x] Phase 7 core: classifier, scope tables, Stripe guard, CREDITS.md check, planner (CLI flow pending)
- [ ] Phase 8: bake-off harness + benchmark method (live runs deferred)
- [ ] Phase 9: CLI polish, README, docs site content, landing page (React/Vite), REPORT for the user

## Next up

CLI (commander) -> workflow templates -> notify-worker -> landing site -> README/docs -> bench harness -> morning summary.

## Notes for the next session

- Node lives in `~/.local/node/bin` (prefix PATH). pnpm 9.
- Keys: `.env` (GROQ, GEMINI) and `OPENROUTER_API_KEY` in the shell. Free calls only.
- Do not deploy anything. Do not touch other repos. Push straight to `main`, never force-push.
