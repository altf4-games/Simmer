# Build state (unattended overnight build, started 2026-12-13)

This file lets any fresh session resume the build. Update it after each step.
A cron watchdog on the build VM (`~/.local/bin/simmer-build-watchdog.sh`) resumes the build after a
session limit and removes itself when this file says `STATUS: DONE`.

STATUS: IN PROGRESS

## Plan (in order)

- [x] Repo scaffold, toolchain, docs skeleton
- [ ] Phase 0: reality-check workflows (docker --network none, 5-tick dispatch chain), header capture script, RFC 8291 test
- [ ] Phase 1: registry schema + providers.yml, ledger (windows, classification), `doctor`
- [ ] Phase 2: edit format parser/applier, stories model, ladder, thin worker loop, checkpoints
- [ ] Phase 3: three-job workflow templates, path allowlist, key scanner, package gate, malicious fixtures
- [ ] Phase 4: scheduler (next_wake, chain dispatch, cron layers, pinger worker), kill switch
- [ ] Phase 4b: money budgets, policy, anthropic_api + claude_code_cli adapters, limit-text parser
- [ ] Phase 5: estimator (Markov ladder, reset epochs, Monte Carlo P50/P80)
- [ ] Phase 6: notify-worker (VAPID, RFC 8291 in Web Crypto, D1, rate limits), ntfy/Discord fallbacks
- [ ] Phase 7: scoping flow, brand/refusal classifier, Stripe guard, CREDITS.md check
- [ ] Phase 8: bake-off harness + benchmark method (live runs deferred)
- [ ] Phase 9: CLI polish, README, docs site content, landing page (React/Vite), REPORT for the user

## Notes for the next session

- Node lives in `~/.local/node/bin` (prefix PATH). pnpm 9.
- Keys: `.env` (GROQ, GEMINI) and `OPENROUTER_API_KEY` in the shell. Free calls only.
- Do not deploy anything. Do not touch other repos. Push straight to `main`, never force-push.
