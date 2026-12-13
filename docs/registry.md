# The provider registry

`registry/providers.yml` describes every provider Simmer knows: what kind it is, where its API lives, its free limits, how those limits reset, what its error codes mean, and whether it may train on what you send it. Changing a provider's tier is a data change to this file, never a code change.

Every entry carries a `verified` block with a date, a source and a confidence. `simmer doctor` and `simmer registry list` warn about entries older than 45 days or marked low confidence.

The numbers are priors. While running, the ledger learns real limits from rate-limit headers where a provider sends them (Groq, OpenRouter on 429), from usage endpoints (OpenRouter's `/api/v1/key`), and otherwise from the first 429 it sees for each model.

## An entry

```yaml
- id: groq
  name: Groq
  kind: free_api # free_api | paid_api | agent_subscription
  compat: openai # openai | anthropic | claude_code_cli
  base_url: https://api.groq.com/openai/v1
  key_env: GROQ_API_KEY # the secret holding the key
  scope: org # what the limit is counted against: org | project | key | account | ip
  verified: { date: 2026-12-13, source: <url or capture>, confidence: medium }
  signals:
    header_style: openai # openai | anthropic | none
    remaining_requests_is: rpd # what x-ratelimit-*-requests means for this provider
    remaining_tokens_is: tpm
    exhausted_http: [429]
    removed_http: [402, 403, 404]
  data_terms: { trains_on_inputs: no_without_permission, confidence: low }
  reset:
    rpd: rolling_or_unknown # continuous | rolling | rolling_or_unknown | one_time | monthly[:tz] | fixed_daily:<tz>
    tpm: continuous
  models:
    - id: openai/gpt-oss-120b
      strength: 4 # 1-5, a hand-set prior until the bake-off measures it
      context_tokens: 131072
      tiers: [planner, implementer, fixer]
      limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 }
```

Leave a limit out rather than guess it. An unknown daily limit is learned from the first 429 for that model.

## Status codes

A 429 means "wait". A 402, 403 or 404, or "model not found", means the free tier may have been removed: one such answer marks the model `degraded`; two on different days, or the model missing from the provider's model list, marks it `removed_suspected` and takes it out of routing, with a line in the morning report. A 402 is never retried as if it were a 429.

## Overriding

Put entries in `simmer/providers.yml` in your repository. An entry with an existing `id` replaces the built-in one completely; a new `id` adds a provider.

## Updating the built-in registry

Edit `registry/providers.yml`, add the source and today's date to the entry's `verified` block and to `docs/verified-facts.md`, then run `pnpm embed` so the CLI carries the new copy. A test fails if the embedded copy and the file differ.
