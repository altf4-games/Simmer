<p align="center"><img src="docs/logo.svg" alt="" width="72" height="72"></p>

<h1 align="center">Simmer</h1>

<p align="center"><b>Stop babysitting rate limits.</b><br>Give it a task tonight; wake up to green tests and an honest account of what is not finished.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/simmer-cli"><img src="https://img.shields.io/npm/v/simmer-cli?color=e8975e&label=npm" alt="npm version"></a>
  <a href="https://github.com/altf4-games/Simmer/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/altf4-games/Simmer/ci.yml?branch=main&label=ci" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-2a2a44" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022-b7c3d6" alt="Node 22 or later">
</p>

<p align="center">
  <a href="https://simmer-cli.vercel.app">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/getting-started.md">Guide</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="https://github.com/altf4-games/Simmer/issues">Report a bug</a>
</p>

<p align="center"><img src="docs/screenshots/app-build.png" alt="The Simmer app in a terminal: a CSV to JSON tool being built story by story, with a live line for the current attempt" width="820"></p>

Simmer is a command-line tool that builds small projects in your own repository, one tested story at a time. It runs on **free LLM tiers** by default. When every free model you have a key for is out of quota, it notes when the next one resets, waits, and carries on. You get commits on a separate branch, a draft pull request, a report of what passed and what did not, and an estimate of how much is left.

It is for side projects, portfolios and hackathon scaffolds: new code with clear tests. It is not for production systems, and not for doing someone else's assignment.

> [!NOTE]
> **Status: early (v0.1).** The core is built and tested against recorded fixtures, and real builds have run on a laptop with only a free Groq key. A full overnight run on GitHub's hosted runners has not been done yet. Free models still fail some stories, and Simmer says so instead of pretending. Treat every number here as a starting guess until the public benchmark exists.

## Contents

- [Why Simmer](#why-simmer)
- [Quick start](#quick-start)
- [Using the app](#using-the-app)
- [Overnight on GitHub Actions](#overnight-on-github-actions)
- [How it works](#how-it-works)
- [Commands](#commands)
- [Recipes](#recipes-tell-it-what-you-want)
- [Providers and free tiers](#providers-and-free-tiers)
- [Safety](#safety)
- [Money and Claude](#money-and-claude)
- [Troubleshooting](#troubleshooting)
- [What the first real runs showed](#what-the-first-real-runs-showed)
- [Contributing](#contributing)

## Why Simmer

Plenty of tools loop a coding model over a task. Simmer is built around the part they skip: **limits**.

- **Waits out every limit.** A ledger tracks each provider's requests and tokens per minute and per day, and when each resets. When everything is used up it sleeps until the earliest reset instead of failing.
- **Free first, money never by accident.** The default policy is `free_only`. Paid models need an explicit policy and hard caps, checked in code before every call.
- **Tests first, then frozen.** Each story's acceptance tests are written before any code, and the model being judged can never edit them.
- **An honest ETA.** Always a range with a confidence label, recomputed from measured speed after every attempt.
- **Yours.** It runs on your machine or in your own GitHub Actions, with your own keys. There is no Simmer server.

## Quick start

You need **Node 22 or later**, **git**, and one free API key. A [Groq](https://console.groq.com) key needs no card and is enough to start.

```sh
mkdir my-idea && cd my-idea && git init      # or use any existing repo
echo "GROQ_API_KEY=gsk_your_key" > .env       # keys can also come from your shell
echo ".env" >> .gitignore
npx simmer-cli
```

That opens the app. Inside it:

1. Type `/init` to set the repo up.
2. Type what you want built, in plain words: _a CLI that converts CSV files to JSON_. Answer up to three questions about it, or press Enter to take the default shown in brackets.
3. Type `/start` to approve the plan, then `/run` to build it.

Leave whenever you like with **Ctrl-C twice**: the build keeps running in the background. Run `npx simmer-cli` in the same folder to see what it did. The [getting-started guide](docs/getting-started.md) walks through a first build in more detail.

## Using the app

`simmer` with no arguments, in a terminal, opens a full-window app like Claude Code: you type at the bottom, history scrolls inside it, and quitting gives your terminal back as it was.

<p align="center"><img src="docs/screenshots/app-plan.png" alt="Planning in the app: three questions answered with their defaults, warnings about test files the planner had to fix, then five stories with sizes and dependencies" width="820"></p>

- **Planning.** A model scopes your request first: what a small first version includes, what waits, what is never built, and up to three questions that matter for that project. Then it writes stories, each with frozen acceptance tests.
- **Building.** `/run` builds one story at a time. The live line shows the story, the model and the stage, and counts down while a rate limit refills.
- **Leaving and coming back.** Ctrl-C twice (or `/quit`) leaves the app; the build keeps going in the background. Opening `simmer` again in the same repo shows what happened while you were away and follows it live.
- **Stopping.** Esc or `/stop` stops the build after its current step. `simmer stop` does the same from any terminal, even with the app closed.
- **Everything else** is a slash command. Type `/` for the list.

<p align="center"><img src="docs/screenshots/app-commands.png" alt="The command menu that opens when you type a slash: run, stop, plan, start, status, story, log and eta, each with a one-line description" width="820"></p>

| Key                      | What it does                                                          |
| ------------------------ | --------------------------------------------------------------------- |
| `/`                      | open the command menu                                                 |
| Tab                      | complete a command                                                    |
| ↑ / ↓                    | earlier commands                                                      |
| PgUp / PgDn, mouse wheel | scroll the history                                                    |
| Esc                      | stop the build after this step; jump back to the bottom when scrolled |
| Ctrl-C                   | clear the input; twice to leave (a build keeps running)               |
| Ctrl-L                   | clear the screen                                                      |

Colour follows `NO_COLOR` and `FORCE_COLOR`; `SIMMER_ASCII=1` uses plain ASCII instead of box drawing. The terminal UI is Simmer's own code, with no dependencies.

## Overnight on GitHub Actions

The same build can run in your own repository on GitHub Actions, waking itself when quota comes back and ending in a draft pull request.

```sh
npx simmer-cli init                         # writes .github/workflows/simmer-tick.yml and simmer/config.yml
gh secret set GROQ_API_KEY                  # one key per provider, made just for Simmer
gh secret set OPENROUTER_API_KEY            # optional: more free models
gh secret set SIMMER_DISCORD_WEBHOOK        # optional: a message when the night ends (or SIMMER_NTFY_TOPIC)
npx simmer-cli doctor                       # checks pins, permissions and secrets
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start                        # prints the estimate, then starts the first tick
```

<p align="center"><img src="docs/screenshots/eta.png" alt="simmer eta: 4 stories left, 1 night, P50 and P80 finish times, medium confidence from 10 measured attempts, about 39% may be parked" width="760"></p>

Each workflow run is one short **tick**: pick a story, ask a model for a patch, check it, run the tests, record the result. A passing story becomes a commit on `simmer/work`. State lives as plain JSON and Markdown on `simmer/state`, so you can read it, diff it and fix it by hand. When all quota is gone the tick records when to wake and exits; scheduled runs that wake early exit in seconds.

Public repositories get Actions minutes free. Private ones use your monthly allowance, so `simmer init` asks which you want.

## How it works

```
 request or RECIPE.md
        │
        ▼
      plan ──────► scope (now / later / never) + up to 3 questions
        │
        ▼
 stories + frozen acceptance tests
        │
        ▼
 ┌─────────────────── one tick ───────────────────┐
 │  generate  →  prepare  →   test    →  publish  │ ◄── sleeps until the next
 │  (one key)   (no key)    (no key,    (no key,  │     reset when every model
 │                           no net)     writes)  │     is out of quota
 └────────────────────────────────────────────────┘
        │
        ▼
 commits on simmer/work · draft PR · morning report
```

When a story fails, it goes up a **ladder**: retry with the failing output, a stronger model, a split into two smaller stories, and finally **parked** with the reason. Stories that do not depend on a parked one carry on. Parked stories are in the morning report, never dropped.

Some checks keep "green" honest:

- **Test lint** at planning time sends back tests that cannot fail or cannot pass: no assertions, only literals, `.skip`, network calls, running the test runner or a build tool inside a test, or checking the test runner's config.
- **Special-casing check.** A patch that compares against the tests' own distinctive values, or checks whether it is running under a test, is rejected.
- **Suspect tests.** When two different models fail the same frozen test with the same assertion, the story is parked with "the test may be wrong" instead of being split.
- **Flaky tests.** Failing test files run once more; a test from an earlier story that passes on the rerun is reported as flaky.

## Commands

| Command                 | What it does                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| `simmer`                | the app in a terminal; the dashboard or a getting-started guide otherwise |
| `simmer init`           | add the tick workflow and a config file to this repo                      |
| `simmer plan [request]` | scope a request (or `RECIPE.md`) into stories with frozen tests           |
| `simmer start`          | approve the plan and start the first tick (`--no-dispatch` only approves) |
| `simmer run --local`    | build on this machine instead of GitHub Actions                           |
| `simmer status`         | progress, quota, estimate and anything that needs you                     |
| `simmer watch`          | the same dashboard, live (q quits)                                        |
| `simmer log`            | what happened, in order (`--json` for scripts)                            |
| `simmer story S04`      | one story: its tests, every attempt, the last failure                     |
| `simmer retry S04`      | put a parked story back in the queue                                      |
| `simmer skip S04`       | park a story by hand                                                      |
| `simmer eta`            | how much is left, as a range with a confidence label                      |
| `simmer report`         | the morning report                                                        |
| `simmer stop`           | stop a local build after its step; on GitHub, set the kill switch         |
| `simmer resume`         | clear the kill switch                                                     |
| `simmer doctor`         | check config, workflow pins, repo settings and secrets                    |
| `simmer recipe`         | write or check `RECIPE.md`                                                |
| `simmer registry list`  | providers, their kind, and when their limits were last checked            |
| `simmer completion zsh` | shell completion for bash, zsh and fish                                   |

<p align="center"><img src="docs/screenshots/status.png" alt="The simmer dashboard: 4 of 9 stories passed, S05 being retried, S07 parked with a reason, quota bars per Groq model, an estimate of one night with medium confidence, and what needs you" width="760"></p>

`simmer story` shows one story's tests, attempts and last failure, and `simmer log` is the night in order:

<p align="center">
  <img src="docs/screenshots/story.png" alt="simmer story S05: failing, two attempts on gpt-oss-120b and qwen3.8-27b, both failing the same streak test" width="49%">
  <img src="docs/screenshots/log.png" alt="simmer log: passes with commit hashes, failures, blocked patches, a parked story and a daily token limit" width="49%">
</p>

## Recipes: tell it what you want

A one-line request is enough to start, but a recipe gets you what you meant. `simmer recipe` writes `RECIPE.md` at the root of your repo: what to build, what done means, what never to build, the stack, and house rules. `simmer plan` with no request reads it; the "done means" lines become frozen tests, and the house rules go out with every story.

```sh
npx simmer-cli recipe --example wordcount-cli   # or habit-api, reading-list; plain `recipe` for a blank one
npx simmer-cli recipe --check                    # what the planner will see
npx simmer-cli plan
```

<p align="center"><img src="docs/screenshots/recipe.png" alt="simmer recipe --example wordcount-cli: what will be built, deferred and never built, the done-means lines that become tests, and the notes sent with every story" width="760"></p>

Keep it short and write it yourself: context files written by a model tend to make agents worse. More in [docs/recipes.md](docs/recipes.md).

## Providers and free tiers

Provider limits live in [`registry/providers.yml`](registry/providers.yml) as data, each entry with a date, a source and a confidence. They are starting guesses: Simmer corrects them from the rate-limit headers and 429 answers it actually gets. A tier that disappears (HTTP 402 or 403, a model that no longer exists) is marked as removed, never retried as a rate limit.

| Provider   | Key                  | Notes                                                               |
| ---------- | -------------------- | ------------------------------------------------------------------- |
| Groq       | `GROQ_API_KEY`       | the best start: several models, each with its own daily token limit |
| OpenRouter | `OPENROUTER_API_KEY` | free models with a daily request allowance, reset at 00:00 UTC      |
| Gemini     | `GEMINI_API_KEY`     | the free tier may be used for training, so private code skips it    |
| Anthropic  | `ANTHROPIC_API_KEY`  | paid: only with a policy that allows it, and hard caps              |

By default (`private_code: false`) every free tier with a key is used, OpenRouter included; some may train on what you send. Set `private_code: true` and Simmer only sends code to providers whose terms say they do not train on it. `simmer registry list` shows everything Simmer knows, and the [website](https://simmer-cli.vercel.app/#limits) has the free-tier table.

## Safety

Each tick is split so that no job both holds a secret and runs untrusted code:

| Job      | Has                                                  | Never has                                  |
| -------- | ---------------------------------------------------- | ------------------------------------------ |
| generate | one provider key, read-only checkout                 | any way to run code, any write token       |
| prepare  | network to install dependencies (`--ignore-scripts`) | secrets                                    |
| test     | the patch and its dependencies                       | secrets, network (`docker --network none`) |
| publish  | write access to `simmer/state` and `simmer/work`     | LLM keys, any way to run generated code    |

Patches are text, and every path is checked against an allowlist before anything is written: `.github/`, dotfiles, `simmer/`, lockfiles and the frozen tests are out of reach. New npm packages must exist, be old and popular enough, and not be GPL-family. Every log and artifact is scanned for key-shaped strings, and a hit stops the run. Every third-party action is pinned to a commit SHA.

On your own machine, tests run in Docker when it is available, or else in an unprivileged Linux namespace sandbox with no network, a read-only system, and none of your environment or home directory. With neither, tests do not run. Details in [docs/threat-model.md](docs/threat-model.md).

## Money and Claude

The default policy, `free_only`, never calls a paid API. To let Simmer move up to paid models, set a policy and hard caps in `simmer/config.yml`:

```yaml
policy: free_first
budget: { per_attempt_usd: 0.50, per_story_usd: 2, per_night_usd: 5, total_usd: 20 }
```

Before each paid call, the worst-case cost is checked against every remaining budget, in code, so a model that says "keep going" changes nothing. Paid calls stop at 80% of any budget. Set a spend limit in each provider's console as well.

**Claude:** an Anthropic API key works like any other provider and is the recommended way. Claude Code on your own subscription can run on your own machine (`claude.mode: local`): Simmer starts the `claude` you installed and signed in to yourself, gives it file tools only, and never reads, copies or stores your login. Whether heavy unattended use fits a plan's "ordinary, individual usage" is not settled; read [docs/claude.md](docs/claude.md) first.

## Troubleshooting

<details>
<summary><b>It says "Blocked: needs you"</b></summary>

A story was parked, and the stories after it depend on it. `simmer story S01` shows why: every attempt, the model, and the failing test output. Fix the test or the code by hand on `simmer/work` and run `simmer retry S01`, or `simmer skip S01` to move on. If the plan itself looks wrong, make a new one with `simmer plan`.
</details>

<details>
<summary><b>It is "waiting for quota" for a long time</b></summary>

`simmer status` shows each model's remaining quota and when it comes back. Providers reset at different times: OpenRouter's free requests at 00:00 UTC, Gemini's at midnight Pacific, and Groq's daily limits roll over continuously (Groq does not publish the exact timing). A key for another provider gives Simmer more to choose from; with `private_code: false` it can also use providers that may train on inputs.
</details>

<details>
<summary><b>"stopped: awaiting approval"</b></summary>

The plan has not been approved yet. Type `/start` in the app, or run `simmer start --no-dispatch` (approve only) before `simmer run --local`.
</details>

<details>
<summary><b>No tests ran: no sandbox</b></summary>

Simmer never runs generated code outside a sandbox. Install Docker, or on Linux make sure unprivileged user namespaces are allowed (`unshare --user --net true` should succeed).
</details>

## What the first real runs showed

On 13 and 14 December 2026 Simmer built the `wordcount-cli` recipe on a laptop with only a free Groq key. The first run made 51 model calls in 35 minutes, about 229,000 tokens, paid nothing, and stopped itself at its cap of 80 ticks a night. Three of seven stories passed. Later builds of small games and CLIs in empty repositories found more problems, each now fixed and tested:

- Models answered in other patch formats (OpenAI's `apply_patch`, sometimes as a tool call Groq returns as HTTP 400). Both are now read as patches, under the same path rules.
- Frozen tests written by the planner were sometimes wrong: a full path where `wc` prints the name, 27 characters for a 26-character string, `npx vite build` expecting "Built in" when Vite prints "built in", synchronous calls on `fs/promises`. Test lint now sends these back to the planner, and the suspect-test check parks what gets through.
- A planner test demanded a vitest config that hid the acceptance tests from the runner. Tests now run through a harness config that always includes them.
- In empty repos, models "edited" files that did not exist yet, and wrote a `package.json` without vitest. The first now creates the file; the second gets a clear message back instead of a stack trace.
- A stuck queue was shown as a 4-hour "waiting for quota". It now says "Blocked: needs you" and why.

<p align="center"><img src="docs/screenshots/run-local.png" alt="simmer run --local: S02 failing twice on qwen3.8-27b, a one-minute wait for the per-minute token limit, a malformed answer, S02 parked, and the run stopping because S03 depends on it" width="760"></p>

## Contributing

Issues and pull requests are welcome. Real runs, good or bad, are the most useful thing to share: open an issue with `simmer log --json` and `simmer report` attached (check them for anything private first).

```sh
git clone https://github.com/altf4-games/Simmer && cd Simmer
pnpm install                                        # Node 22, pnpm 9
./scripts/check.sh                                  # lint, typecheck, tests, action pins, key scan
node --conditions=source packages/cli/src/bin.ts    # run the CLI from source
```

- `packages/core` has no I/O and is where new logic goes first, test first. Tests use recorded fixtures, never live providers.
- Any non-obvious decision gets a dated entry in [docs/decisions.md](docs/decisions.md); provider and platform facts go in [docs/verified-facts.md](docs/verified-facts.md) with a source and a confidence.
- Changes to `templates/workflows/` must keep the safety split, pins and scanner intact; see [docs/threat-model.md](docs/threat-model.md).

```
packages/core           pure logic: registry, ledger, estimator, loop, edits, guards, push crypto
packages/actions        the tick stages (generate, prepare, test, publish) and their I/O
packages/cli            the simmer command and the app
packages/notify-worker  optional web push relay (Cloudflare Worker + D1)
registry/providers.yml  provider limits as data, each entry dated and sourced
templates/workflows     the tick workflow that init writes into your repo
site                    the landing page (React + Vite, on Vercel)
docs                    guide, configuration, decisions, verified facts, threat model
```

The CLI screenshots come from `packages/cli/scripts/screens.ts`, which records the real commands on a demo repo with the clock pinned to 01:12; the app screenshots are from real sessions.

## Licence

MIT. Code that Simmer generates in your repository is yours to license as you choose; Simmer makes no claim on it. The morning report includes a note that the code was written with AI assistance.
