# Simmer

Stop babysitting rate limits. Give it a task tonight; wake up to green tests and an honest account of what is not finished.

Simmer is a command-line tool that builds small projects in your own GitHub repository while you sleep. It runs on free LLM tiers by default. When every free model you have a key for is out of quota, it records when the next one resets, exits, and starts again at that time. In the morning there is a draft pull request, a report of what passed and what did not, and a new estimate of how many nights are left.

It is for side projects, portfolios and hackathon scaffolds: greenfield code with clear tests. It is not for production systems, and not for doing someone else's assignment.

> **Status: early.** The core (ledger, estimator, loop, guards, CLI, relay) is built and tested against recorded fixtures. It has not yet completed an overnight run on GitHub's hosted runners; the Phase 0 checks in `.github/workflows/phase0-*.yml` still need to run. Treat every number here as a starting guess until the benchmark exists.

## How a night goes

```sh
npx simmer-cli init                       # writes .github/workflows/simmer-tick.yml and simmer/config.yml
gh secret set GROQ_API_KEY                # one key per provider, made just for Simmer
gh secret set OPENROUTER_API_KEY
npx simmer-cli doctor                     # checks pins, permissions, secrets
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start
```

`plan` cuts the request down to something buildable, splits it into small stories, and writes each story's acceptance tests first. Those tests are then frozen: the code generator can never edit `tests/acceptance/`. A request to clone a named product is rewritten into an original one, and requests for things like credential harvesters are refused.

`start` prints an estimate before anything runs, always as a range with a confidence label, for example "2 nights (3 at worst), low confidence: nothing measured yet". After every attempt the estimate is recomputed from what was actually measured.

Each GitHub Actions run is one short tick: pick a story, ask a model for a patch, check it, run the tests, record the result. A passing story becomes a commit on the `simmer/work` branch. State lives in plain JSON and Markdown on the `simmer/state` branch, so you can read it, diff it and fix it by hand. When all quota is gone the tick writes `next_wake` and exits; scheduled runs that wake up early exit in seconds.

## Tell it what you want: RECIPE.md

A one-line request is enough to start, but a recipe gets you what you meant. `simmer recipe` writes `RECIPE.md` at the root of your repo: what to build, what done means, what never to build, the stack, and house rules. `simmer plan` with no request reads it, and the house rules are sent with every story.

```sh
npx simmer-cli recipe --example wordcount-cli   # or habit-api, reading-list; or plain `recipe` for a blank one
npx simmer-cli recipe --check                    # shows what the planner will see
npx simmer-cli plan
```

Keep it short and write it yourself. Context files written by a model tend to make agents worse, not better. See `docs/recipes.md`.

## Watching it

```sh
simmer                 # the dashboard when a build exists, a getting-started guide when not
simmer watch           # the same dashboard, live (q quits, r refreshes, l prints the recent log)
simmer log -n 30       # what happened, newest last; --json for scripts
simmer story S04       # one story: its tests, every attempt, the last failure
simmer retry S04       # put a parked story back in the queue, ladder from the start
simmer skip S04        # park it yourself
simmer completion zsh  # bash, zsh and fish
simmer run --local     # run ticks on this machine, with a live line per tick and a countdown while quota refills
```

Colour follows `NO_COLOR` and `FORCE_COLOR`. `SIMMER_ASCII=1` swaps the box drawing and symbols for plain ASCII.

## When a story cannot be done

The generator may answer `PARK: <why>` instead of a patch. When two different models say a story cannot be done, it is parked with their reason and the night moves on to stories that do not depend on it. Parked stories are in the morning report, never dropped.

Four more checks keep "green" honest:

- **Test lint** at planning time flags acceptance tests that cannot fail: no assertions, only literals, `.skip`, network calls.
- **Special-casing check**: a patch that compares against the tests' own distinctive literals, or checks whether it is running under a test, is rejected and the model is told to implement the general behaviour.
- **Suspect tests**: when two different models fail the same frozen test with the same assertion, the story is parked with "the test may be wrong" instead of being split. In the first real run the test passed a full path and expected only the file name. Fix the test by hand on the work branch, commit, and `simmer retry` the story.
- **Flaky tests**: failing test files are run once more. A test from an earlier story that passes on the rerun counts as flaky and is reported; the current story's own tests must pass cleanly.

## The safety split

Each tick runs as separate jobs so that no job holds a secret and also runs untrusted code:

| Job      | Has                                                  | Never has                                  |
| -------- | ---------------------------------------------------- | ------------------------------------------ |
| generate | one provider key, read-only checkout                 | any way to run code, any write token       |
| prepare  | network to install dependencies (`--ignore-scripts`) | secrets                                    |
| test     | the patch and its dependencies                       | secrets, network (`docker --network none`) |
| publish  | write access to `simmer/state` and `simmer/work`     | LLM keys, any way to run generated code    |

Generated patches are text. Paths are checked against an allowlist before anything is written: `.github/`, dotfiles, `simmer/`, lockfiles and the frozen tests are out of reach. New npm packages must exist, be old and popular enough, and not be GPL-family, or the story is parked with the reason. Every artifact is scanned for key-shaped strings, and a hit stops the run. All third-party actions are pinned to commit SHAs. More in [docs/threat-model.md](docs/threat-model.md).

## Money

The default policy is `free_only`, which never calls a paid API. To let Simmer escalate to paid models, set `policy: free_first` and hard caps in `simmer/config.yml`:

```yaml
policy: free_first
budget: { per_attempt_usd: 0.50, per_story_usd: 2, per_night_usd: 5, total_usd: 20 }
```

Before each paid call the worst-case cost (prompt at the input price plus the full `max_tokens` at the output price) is checked against every remaining budget. The check is in code, not in the prompt, so a model that says "keep going" changes nothing. Paid calls stop at 80% of a budget. Set a spend limit in each provider's console as well.

## Claude

An Anthropic API key works like any other provider, with its rate-limit headers read on every call. This is the recommended way to use Claude with Simmer.

Claude Code on your own subscription can run on your own machine with `simmer run --local` and `claude.mode: local`. Simmer starts the `claude` you installed and signed in to yourself, gives it file tools only, and turns its changes back into a text patch that goes through the same checks. It never reads, copies or stores your Claude login. Whether heavy unattended use fits a plan's "ordinary, individual usage" is not settled; read [docs/claude.md](docs/claude.md) before turning it on. Running a subscription inside GitHub Actions is not supported in this version.

## Notifications

Pick one or more: web push through the relay in `packages/notify-worker` (you deploy it to your own Cloudflare account), an ntfy topic, or a Discord webhook. Each night sends at most one message per kind: finished, stopped, or waiting. The draft pull request is always there as well.

## Running on your own machine

`simmer run --local` runs the same stages in a loop on your computer, with keys from your shell or a `.env` file in the repo (keep it out of git). On a laptop, waiting for a reset inside the process is fine.

Tests still run with no network and no secrets. Docker is used when it is available. On Linux without Docker, Simmer uses an unprivileged namespace sandbox (`unshare`): no network, a read-only view of the system, only the project directory writable, and none of your environment variables or home directory visible. Docker is the stronger of the two. Set `SIMMER_SANDBOX=docker-only` to refuse the namespace sandbox. If neither is available, tests do not run.

## Repository layout

```
packages/core           pure logic: registry, ledger, estimator, loop, edits, guards, push crypto
packages/actions        the five tick stages and their I/O
packages/cli            the simmer command
packages/notify-worker  web push relay (Cloudflare Worker + D1) and the opt-in page
registry/providers.yml  provider limits as data, each entry dated and sourced
templates/workflows     the tick workflow that init writes into your repo
site                    the landing page
fixtures                captured rate-limit headers (sanitized) and hostile patches
docs                    decisions, verified facts, threat model, configuration
```

## Development

Node 22 and pnpm 9.

```sh
pnpm install
./scripts/check.sh        # lint, typecheck, tests, action pins, key scan
```

`packages/core` has no I/O and is where new logic goes first, test first. Tests use recorded fixtures, never live providers. Any non-obvious decision gets a dated entry in [docs/decisions.md](docs/decisions.md); provider and platform facts go in [docs/verified-facts.md](docs/verified-facts.md) with a source and a confidence.

## Licence

MIT. Code that Simmer generates in your repository is yours to license as you choose; Simmer makes no claim on it. The morning report includes a note that the code was written with AI assistance.
