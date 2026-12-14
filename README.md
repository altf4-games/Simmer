# Simmer

Stop babysitting rate limits. Give it a task tonight; wake up to green tests and an honest account of what is not finished.

Simmer is a command-line tool that builds small projects in your own GitHub repository while you sleep. It runs on free LLM tiers by default. When every free model you have a key for is out of quota, it records when the next one resets, exits, and starts again at that time. In the morning there is a draft pull request, a report of what passed and what did not, and a new estimate of how many nights are left.

Website: [simmer-cli.vercel.app](https://simmer-cli.vercel.app) · npm: `simmer-cli`

It is for side projects, portfolios and hackathon scaffolds: greenfield code with clear tests. It is not for production systems, and not for doing someone else's assignment.

<p align="center"><img src="docs/screenshots/status.png" alt="The simmer dashboard: 4 of 9 stories passed, S05 being retried, S07 parked with a reason, quota bars per Groq model, an estimate of one night with medium confidence, and what needs you" width="760"></p>

<p align="center"><sub><code>simmer</code> at 01:12 on a demo project. Every screen in this README is the command's own output.</sub></p>

> **Status: early.** The core (ledger, estimator, loop, guards, CLI, relay) is built and tested against recorded fixtures, and real builds have run on a laptop with only a free Groq key (see [What the first real runs showed](#what-the-first-real-runs-showed)). It has not yet completed an overnight run on GitHub's hosted runners; the Phase 0 checks in `.github/workflows/phase0-*.yml` still need to run. Treat every number here as a starting guess until the benchmark exists.

## Try it on your machine

Run `npx simmer-cli` inside any git repository, even a brand-new one with no commits. It opens an app that takes the whole terminal window, like Claude Code: you type at the bottom, and its history scrolls inside the app (mouse wheel or PgUp/PgDn, Esc to jump back down). Quitting gives you your terminal back exactly as it was.

<p align="center"><img src="docs/screenshots/app-build.png" alt="The Simmer app: a header box, the commands typed so far, a live line saying S02 is being checked, the input box, and a status line with 1 of 5 stories passed" width="760"></p>

- Type what you want built in plain words: _a CLI that converts CSV files to JSON_. A model scopes it first: what a small first version includes, what waits, and up to three questions that matter for that project (for a game: where it runs, how progress is saved). Answer in the same box, or press Enter to take the default shown in brackets. Then it writes stories with frozen tests.
- `/start` approves the plan. `/run` builds it here, one story at a time; the live line shows the story, the model and the stage, and counts down while a rate limit refills.
- You can leave while it builds (Ctrl-C twice, or `/quit`): the build keeps running in the background. Run `simmer` in the same repo again to see what it did and follow it live.
- Esc or `/stop` stops the build after its current step, and `simmer stop` does the same from any terminal, even with the app closed.
- Type `/` for every command: `/status`, `/story S03`, `/log`, `/eta`, `/retry S03`, `/skip S03`, `/recipe`, `/doctor`. Tab completes, ↑ and ↓ go through what you typed before.

<p align="center"><img src="docs/screenshots/app-commands.png" alt="The command menu that opens when you type a slash: run, stop, plan, start, status, story, log and eta, each with a one-line description" width="760"></p>

Keys come from your shell or a `.env` file in the repo (add `.env` to `.gitignore`). A free Groq key is enough to start: [console.groq.com](https://console.groq.com).

## How a night goes on GitHub

The same build can run overnight on GitHub Actions in your own repository instead, waking itself up when quota comes back. Outside a terminal, `simmer` prints the next step:

<p align="center"><img src="docs/screenshots/welcome.png" alt="The getting-started box: cd into your repo (done), simmer init (next), simmer plan, simmer start" width="620"></p>

```sh
npx simmer-cli init                       # writes .github/workflows/simmer-tick.yml and simmer/config.yml
gh secret set GROQ_API_KEY                # one key per provider, made just for Simmer
gh secret set OPENROUTER_API_KEY
npx simmer-cli doctor                     # checks pins, permissions, secrets
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start
```

`plan` cuts the request down to something buildable, splits it into small stories, and writes each story's acceptance tests first. Those tests are then frozen: the code generator can never edit `tests/acceptance/`. A request to clone a named product is rewritten into an original one, and requests for things like credential harvesters are refused.

`start` prints an estimate before anything runs, always as a range with a confidence label, for example "2 nights (3 at worst), low confidence: nothing measured yet". After every attempt the estimate is recomputed from what was actually measured. `simmer eta` shows it at any time, and names any daily quota reset that falls inside your night, because such a night gets two days of that provider's quota.

<p align="center"><img src="docs/screenshots/eta.png" alt="simmer eta: 4 stories left, 1 night, P50 and P80 finish times, medium confidence from 10 measured attempts, about 39% may be parked" width="760"></p>

Each GitHub Actions run is one short tick: pick a story, ask a model for a patch, check it, run the tests, record the result. A passing story becomes a commit on the `simmer/work` branch. State lives in plain JSON and Markdown on the `simmer/state` branch, so you can read it, diff it and fix it by hand. When all quota is gone the tick writes `next_wake` and exits; scheduled runs that wake up early exit in seconds.

## Tell it what you want: RECIPE.md

A one-line request is enough to start, but a recipe gets you what you meant. `simmer recipe` writes `RECIPE.md` at the root of your repo: what to build, what done means, what never to build, the stack, and house rules. `simmer plan` with no request reads it, and the house rules are sent with every story.

```sh
npx simmer-cli recipe --example wordcount-cli   # or habit-api, reading-list; or plain `recipe` for a blank one
npx simmer-cli recipe --check                    # shows what the planner will see
npx simmer-cli plan
```

<p align="center"><img src="docs/screenshots/recipe.png" alt="simmer recipe --example wordcount-cli: what will be built, deferred and never built, the done-means lines that become tests, and the notes sent with every story" width="760"></p>

Keep it short and write it yourself. Context files written by a model tend to make agents worse, not better. See `docs/recipes.md`.

## Watching it

```sh
simmer                 # the app in a terminal; the dashboard or a getting-started guide otherwise
simmer status          # the dashboard, printed once
simmer watch           # the same dashboard, live (q quits, r refreshes, l prints the recent log)
simmer log -n 30       # what happened, newest last; --json for scripts
simmer story S04       # one story: its tests, every attempt, the last failure
simmer retry S04       # put a parked story back in the queue, ladder from the start
simmer skip S04        # park it yourself
simmer completion zsh  # bash, zsh and fish
simmer run --local     # run ticks on this machine, with a live line per tick and a countdown while quota refills
```

`simmer story` shows one story's frozen tests, every attempt with its model and tokens, and the last failure:

<p align="center"><img src="docs/screenshots/story.png" alt="simmer story S05: failing, two attempts on gpt-oss-120b and qwen3.8-27b, both failing the same streak test, with the assertion" width="760"></p>

`simmer log` is the night in order, grouped by day:

<p align="center"><img src="docs/screenshots/log.png" alt="simmer log: passes with commit hashes, failures, blocked patches, a parked story and a daily token limit, each with time, model and tokens" width="760"></p>

Colour follows `NO_COLOR` and `FORCE_COLOR`. `SIMMER_ASCII=1` swaps the box drawing and symbols for plain ASCII. The terminal UI is Simmer's own code, with no dependencies.

## When a story cannot be done

The generator may answer `PARK: <why>` instead of a patch. When two different models say a story cannot be done, it is parked with their reason and the night moves on to stories that do not depend on it. Parked stories are in the morning report, never dropped.

Four more checks keep "green" honest:

- **Test lint** at planning time flags acceptance tests that cannot fail: no assertions, only literals, `.skip`, network calls.
- **Special-casing check**: a patch that compares against the tests' own distinctive literals, or checks whether it is running under a test, is rejected and the model is told to implement the general behaviour.
- **Suspect tests**: when two different models fail the same frozen test with the same assertion, the story is parked with "the test may be wrong" instead of being split. In the first real run the test passed a full path and expected only the file name. Fix the test by hand on the work branch, commit, and `simmer retry` the story.
- **Flaky tests**: failing test files are run once more. A test from an earlier story that passes on the rerun counts as flaky and is reported; the current story's own tests must pass cleanly.

## What the first real runs showed

On 13 and 14 December 2026 Simmer built the `wordcount-cli` recipe on a laptop with only a free Groq key, three models and no Docker. The first run made 81 ticks and 51 model calls in 35 minutes, about 229,000 tokens and no money, and stopped itself at its cap of 80 ticks a night. Three of seven stories passed.

It also showed where Simmer fell short, and each of these is now fixed and has a test:

- gpt-oss answered in OpenAI's `apply_patch` format, sometimes as a tool call that Groq returns as HTTP 400. Both are now read as patches, under the same path rules.
- gpt-oss spent its whole output budget on hidden reasoning and returned nothing. The registry now sets `reasoning_effort: low` for it.
- Groq's output-tokens-per-minute limit was read as "request too large" instead of a one-minute wait.
- Models imported `./count.js` while the file was `count.ts`. Each prompt now carries a compact map of exports and imports, and the feedback names the files that do exist.
- Two frozen tests written by the planner were wrong: one expected only the file name for a full path, one expected 27 characters for a 26-character string. That led to the suspect-test check above.
- A planner-written test ran `npm test` inside a test, so vitest started itself without end. The sandbox now caps processes, and test lint sends such tests back to the planner.

A later run, with every fix in place:

<p align="center"><img src="docs/screenshots/run-local.png" alt="simmer run --local: S02 failing twice on qwen3.8-27b, a one-minute wait for the per-minute token limit, a malformed answer from gpt-oss-120b, S02 parked, and the run stopping because S03 depends on it" width="760"></p>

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

`simmer run --local` runs the same stages in a loop on your computer (after `simmer plan` and `simmer start --no-dispatch`, which approves the plan without starting a GitHub run), with keys from your shell or a `.env` file in the repo (keep it out of git). On a laptop, waiting for a reset inside the process is fine. In a terminal each tick has a live line (story, model, stage, elapsed time) and quota waits count down; piped to a file, only the result lines are written.

Tests still run with no network and no secrets. Docker is used when it is available. On Linux without Docker, Simmer uses an unprivileged namespace sandbox (`unshare`): no network, a read-only view of the system, only the project directory writable, none of your environment variables or home directory visible, a process cap and a hard time limit. It has no memory limit, so Docker is the stronger of the two. Set `SIMMER_SANDBOX=docker-only` to refuse the namespace sandbox. If neither is available, tests do not run.

## The landing page

`site/` is a one-page React (Vite) site, built for Vercel. The page is one night, 22:00 to 07:00 IST, one band per hour in the colour of the sky at that hour; the morning is the real dashboard. Its provider table is read from `registry/providers.yml` at build time, so it cannot drift from what the tool uses.

<p align="center">
  <img src="docs/screenshots/site-night.png" alt="Landing page at 22:00: the pitch in large type next to a huge 22:00, then the first events of the night" width="49%">
  <img src="docs/screenshots/site-morning.png" alt="Landing page at 07:00: the simmer dashboard on a dark terminal block against a pale morning blue" width="49%">
</p>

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
docs                    decisions, verified facts, threat model, configuration, screenshots
```

## Development

Node 22 and pnpm 9.

```sh
pnpm install
./scripts/check.sh        # lint, typecheck, tests, action pins, key scan
```

`packages/core` has no I/O and is where new logic goes first, test first. The screenshots come from `packages/cli/scripts/screens.ts`, which records the real commands on a demo repository with the clock pinned to 01:12. Tests use recorded fixtures, never live providers. Any non-obvious decision gets a dated entry in [docs/decisions.md](docs/decisions.md); provider and platform facts go in [docs/verified-facts.md](docs/verified-facts.md) with a source and a confidence.

## Licence

MIT. Code that Simmer generates in your repository is yours to license as you choose; Simmer makes no claim on it. The morning report includes a note that the code was written with AI assistance.
