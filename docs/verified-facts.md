# Verified facts

Every provider, GitHub or platform fact Simmer depends on, with its source, the date it was
checked and a confidence level. Values in `registry/providers.yml` must agree with this file.

Confidence levels:

- **high**: read from an official, primary source on the date shown, or measured by us.
- **medium**: official source that is ambiguous, or a primary measurement with a small sample.
- **low**: secondary source, community report, or not yet checked. Do not depend on it without a
  runtime check.

`unknown` means nobody has checked. Every `low` and `unknown` row has a matching runtime check or
Phase 0 workflow listed in the last column.

## Claude Code CLI

Read from `claude --help` on version **2.1.346**, 2026-12-13, on the build VM. Confidence: high
for flag names and choices; behaviour of each flag is not yet exercised by a test.

| Fact                                                 | Value                                                                                                  | Check                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Non-interactive mode                                 | `-p` / `--print`                                                                                       | adapter test with a fake binary                                                      |
| Output formats                                       | `--output-format text \| json \| stream-json` (print mode only)                                        | adapter test                                                                         |
| Restrict built-in tools                              | `--tools "<list>"`, `""` for none, `default` for the default set                                       | adapter builds args from a pinned table                                              |
| Allow / deny lists                                   | `--allowed-tools`, `--disallowed-tools` (space or comma separated)                                     | same                                                                                 |
| Restricted mode                                      | `--restricted` removes Bash, other code-running tools and WebFetch unless `--tools` names them         | same                                                                                 |
| Permission modes                                     | `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk`, `plan`                                | same                                                                                 |
| Unattended prompts                                   | `--permission-prompts none` denies anything that would prompt                                          | same                                                                                 |
| Spend cap                                            | `--max-budget-usd <amount>` (print mode only; API spend)                                               | same                                                                                 |
| Turn cap flag                                        | **none** in 2.1.346 (`--max-turns` absent). Simmer enforces a wall-clock `timeout` instead             | adapter test                                                                         |
| JSON usage fields under subscription                 | unknown                                                                                                | `simmer doctor --claude` prints the raw JSON keys                                    |
| Exit code on a session/weekly limit                  | unknown                                                                                                | limit detection uses output text, falls back to probing                              |
| Limit message wording and time zone                  | unknown; CLAUDE.md quotes `You've hit your session limit · resets 3:45pm` from secondary sources (low) | parser fixtures cover several wordings; unparsed text falls back to jittered probing |
| First release with the `/proc/self/environ` leak fix | reported 2.1.128 (low)                                                                                 | `doctor` enforces a configurable minimum, default 2.1.128                            |

## Providers

Priors from the CLAUDE.md research dated 2026-12-13 unless a row says otherwise. Every one of these
is re-learned at runtime from headers and 429s; the registry values are only starting points.

| Provider                                | Fact                                                                                                                                   | Confidence                | Source                                                                 | Check                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Groq                                    | ~30 RPM, ~1K RPD, 8K TPM, 200K TPD for gpt-oss-120b                                                                                    | medium                    | console.groq.com/docs/rate-limits (Free vs Developer column ambiguous) | header fixture capture                                                                     |
| Groq                                    | `x-ratelimit-*-requests` is per day, `x-ratelimit-*-tokens` is per minute                                                              | medium                    | same                                                                   | `fixtures/headers/groq/*` (see capture log below)                                          |
| Groq                                    | scope is the organization                                                                                                              | medium                    | same                                                                   | none possible without two keys; documented                                                 |
| Gemini                                  | RPD resets midnight Pacific; 429 `RESOURCE_EXHAUSTED`; no rate-limit headers                                                           | medium                    | ai.google.dev docs                                                     | `fixtures/headers/gemini/*`                                                                |
| Gemini                                  | free tier content may be used to improve products                                                                                      | medium                    | Gemini API terms                                                       | surfaced as a `data_terms` warning                                                         |
| OpenRouter                              | `:free` 20 RPM; 50 RPD, 1,000 RPD after $10 of lifetime purchases                                                                      | medium                    | openrouter.ai docs                                                     | `GET /api/v1/key` capture                                                                  |
| SambaNova                               | 20 RPM / 20 RPD / 200K TPD; free tier may have ended 13 Oct                                                                            | low (conflicting sources) | community changelog vs official page                                   | marked `confidence: low`; first 402 marks it removed                                       |
| Cloudflare Workers AI                   | 10,000 Neurons/day, resets 00:00 UTC                                                                                                   | medium                    | developers.cloudflare.com                                              | local counter                                                                              |
| Cerebras                                | $5 trial credit, only after adding a verified payment method; expires 30 days after grant (official rate-limits page, read 2026-12-13) | high                      | cerebras docs                                                          | `trial_expires_at` warning                                                                 |
| Mistral                                 | free API plan gone: HTTP 402 code 2314                                                                                                 | medium                    | research note                                                          | 402 classified as removed                                                                  |
| Cohere                                  | trial 1,000 calls/month, 20 RPM chat                                                                                                   | medium                    | cohere docs                                                            | local counter                                                                              |
| Hugging Face, Gemini CLI, GitHub Models | not routable                                                                                                                           | medium/low                | research notes                                                         | excluded from registry routing                                                             |
| Anthropic API                           | `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}` (RFC 3339), `retry-after` seconds on 429    | high                      | docs.anthropic.com rate limits page                                    | header fixture (synthetic, shape from docs)                                                |
| All                                     | India availability, ToS on unattended use / multiple accounts, free-model coding quality                                               | unknown                   | —                                                                      | bake-off and manual reading                                                                |
| All                                     | prices per model                                                                                                                       | unknown                   | —                                                                      | `price_usd_per_mtok` left `null` until fetched; paid routing refuses a model with no price |

## GitHub

| Fact                                                                    | Value                         | Confidence                                          | Check |
| ----------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------- | ----- |
| `docker run --network none` works on hosted Ubuntu runners              | unknown                       | `.github/workflows/phase0-docker.yml`               |
| `workflow_dispatch` via `GITHUB_TOKEN` starts a new run (unlike pushes) | medium                        | `.github/workflows/phase0-chain.yml` (5-tick chain) |
| Cron is best-effort; minimum 5 minutes; delays and drops happen         | medium                        | three wake-up layers; documented                    |
| Schedules auto-disable after 60 days of inactivity (public repos)       | medium; private repos unknown | `doctor` warning                                    |
| Private repo Free plan: ~2,000 Linux minutes/month                      | medium                        | `init` prints the estimate                          |
| Default setting for "Allow GitHub Actions to create pull requests"      | unknown                       | `doctor` reads the repo setting via API             |
| Self-hosted runner per-minute charge                                    | announced then postponed; low | recheck changelog per release                       |

## Web push

| Fact                                                                     | Confidence | Check                                                    |
| ------------------------------------------------------------------------ | ---------- | -------------------------------------------------------- |
| `TTL` header is required (RFC 8030)                                      | high       | Worker sends it; unit test                               |
| aes128gcm payload encryption (RFC 8291)                                  | high       | unit test against the RFC 8291 Appendix A worked example |
| iOS needs 16.4+ and a Home Screen install                                | medium     | manual check, see morning list                           |
| Workers Free: 100K requests/day, 10 ms CPU; D1 Free: 100K row writes/day | medium     | documented                                               |

## Capture log

Live captures made during the build are listed here with date, endpoint and result. Raw
captures are sanitized (keys, org ids and request ids removed) before they are committed.

| Date       | Provider   | Request                                             | Result                                                                                                                                                                                                                   |
| ---------- | ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-13 | Groq       | `GET /models`                                       | 200; 11 models incl. `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` (131,072 context)                                                                                                                   |
| 2026-12-13 | Groq       | tiny chat, gpt-oss-20b                              | 200; `x-ratelimit-limit-requests: 1000`, `x-ratelimit-limit-tokens: 8000`, `x-ratelimit-reset-requests: 1m26.4s` (Go duration), `x-ratelimit-reset-tokens: 644ms`. **Confirms requests = per day, tokens = per minute.** |
| 2026-12-13 | Groq       | ~10K-token chat                                     | **413** `Request too large ... on tokens per minute (TPM): Limit 8000, Requested 10081`, with `retry-after: 16`. A third class: not a rate limit to wait out, not tier removal. Route to a model whose TPM fits.         |
| 2026-12-13 | Groq       | unknown model                                       | 404 `code: model_not_found`                                                                                                                                                                                              |
| 2026-12-13 | Groq       | (note)                                              | reasoning models spend `max_tokens` on `reasoning` first; `max_tokens: 8` returned empty content. Budget output tokens generously.                                                                                       |
| 2026-12-13 | Gemini     | native + OpenAI-compatible model lists              | 200; no rate-limit headers. `gemini-flash-latest`: 1,048,576 input / 65,536 output                                                                                                                                       |
| 2026-12-13 | Gemini     | tiny chat via `/v1beta/openai`, gemini-flash-latest | 200 on a free key; no rate-limit headers; `total_tokens` exceeds prompt + completion (thinking tokens): count `total_tokens`                                                                                             |
| 2026-12-13 | Gemini     | unknown model                                       | 404 `status: NOT_FOUND`, body is a JSON **array**                                                                                                                                                                        |
| 2026-12-13 | OpenRouter | `GET /api/v1/key`                                   | 200; `is_free_tier: true`, `free_model_daily_requests: {used, limit: 50, remaining}`                                                                                                                                     |
| 2026-12-13 | OpenRouter | chat, `google/gemma-4-31b-it:free`                  | **429** with `metadata.limit_source: upstream_provider_shared_pool`: an upstream shared-pool limit. Classified as a short transient wait, not daily-quota exhaustion.                                                    |
| 2026-12-13 | OpenRouter | chat, `nvidia/nemotron-3.5-lightning:free`          | 200; no rate-limit headers                                                                                                                                                                                               |

## Groq, observed in a live build (2026-12-13)

| Fact                                                                                                                                                                                                                                                            | Source                                                                           | Confidence                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------- |
| `reasoning_effort: "low"` is accepted for `openai/gpt-oss-20b`; usage then reports `completion_tokens_details.reasoning_tokens`                                                                                                                                 | one live call, 2026-12-13                                                        | high (20b), medium (120b, same family, not called) |
| At default effort, gpt-oss-20b can spend a 3,200-token `max_tokens` entirely on reasoning and return empty content                                                                                                                                              | live tick, 2026-12-13                                                            | high (observed once)                               |
| gpt-oss-20b sometimes calls a built-in `repo_browser.apply_patch` tool though none was offered; Groq answers HTTP 400 `tool_use_failed` with the attempted call in `error.failed_generation`                                                                    | live tick, 2026-12-13                                                            | high (observed once)                               |
| qwen/qwen3.8-27b mixes the edit formats (FILE: with a CONTENT block) and, given only some files, loops on "let me read the other test files"                                                                                                                    | live ticks, 2026-12-13                                                           | high (observed twice)                              |
| Groq enforces an output-tokens-per-minute limit (OTPM, 1,000 for qwen/qwen3.8-27b) against `max_tokens`, answering 429 "Request too large … (OTPM)"; the same 3,200-token request passed under a minute later, so it behaves like a bucket, not a hard size cap | live ticks, 2026-12-13                                                           | high (observed 4 times)                            |
| Cloudflare Workers AI: 10,000 Neurons/day, resets 00:00 UTC; Kimi K2.x, GLM-5.x and DeepSeek V4 models need a paid plan                                                                                                                                         | https://developers.cloudflare.com/workers-ai/platform/pricing/ (read 2026-12-13) | high                                               |
| GitHub Models retired 2026-07-30                                                                                                                                                                                                                                | https://github.blog/changelog/2026-07-30-github-models-is-now-retired/           | high                                               |
