# bench

Two things live here: the worker bake-off, and the public benchmark of what free tiers can build.
Both use real keys and real quota, so neither is part of required CI.

## Bake-off protocol

From CLAUDE.md section 7. Each brief is a skeleton repository, a `stories.json`, and acceptance tests
written before any model sees the brief. A run builds the brief from scratch with one model, through
the same five tick stages as the workflow (plan, generate, prepare, test, publish).

```sh
pnpm --filter @simmer/bench bakeoff -- --brief briefs/cli-wordcount \
  --model groq/openai/gpt-oss-20b --model openrouter/google/gemma-4-31b-it:free --runs 3
```

Keys come from the environment, as in `simmer run --local`. Tests run in Docker with no network.
Without Docker the runner refuses; `--unsafe-no-sandbox` runs model-written code directly on your
machine, so use it only on a disposable one. When a model runs out of quota the run stops and counts
it, rather than waiting for the reset.

Measured per run: stories passed, first-try passes, attempts, malformed outputs, forbidden-path
attempts, 429s, input and output tokens, wall time. Raw rows go to `results/<timestamp>.json`.

**Decision rule:** highest passes per 100K tokens, since tokens are the scarce resource. Ties go to
the lower malformed-output rate. `score.ts` implements this and is unit-tested.

## Briefs

| Brief           | Kind | Stories   | Status                                            |
| --------------- | ---- | --------- | ------------------------------------------------- |
| `cli-wordcount` | CLI  | 3         | ready; tests checked against a reference solution |
| CRUD API        | API  | 5 planned | not written yet                                   |
| small web UI    | UI   | 5 planned | not written yet                                   |

The protocol calls for 5 stories across 3 project types. Only the CLI brief exists so far; the other
two need writing with the same care (tests first, checked against a reference solution that is then
deleted).

## Workers

Only Simmer's own thin loop is wired up. Adapter mode for OpenCode, aider or Qwen Code behind the
key-holding proxy is third on the project's cut list and is not built.

## The public benchmark

"What can you build for 0 rupees": the same briefs, run across combinations of free providers,
reporting pass rate and nights needed, with raw data and this method. No results are published yet;
nothing in the docs or on the site may claim a number this benchmark has not measured.

## Header captures

`capture-headers.ts` makes one cheap call per provider and saves the rate-limit headers and error
bodies, scrubbed of keys and ids, under `fixtures/headers/`. Those fixtures drive the ledger tests.
