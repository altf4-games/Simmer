# Getting started

This guide takes you from nothing to a first story built on your own machine, then shows how to leave a build running, come back to it, and move it to GitHub Actions. It takes about ten minutes, most of it waiting for the model.

## 1. What you need

- **Node 22 or later** (`node --version`) and **git**.
- **One free API key.** [Groq](https://console.groq.com) is the best start: no card, several models, and a daily token allowance per model. An [OpenRouter](https://openrouter.ai) key adds more free models with their own daily allowance.
- **A sandbox for the tests.** Simmer never runs generated code outside one. Docker works everywhere; on Linux without Docker, Simmer uses an unprivileged namespace sandbox (`unshare --user --net true` should succeed).

Make a key just for Simmer, so that if it ever leaks you can revoke it without breaking anything else.

## 2. Make a repo and add the key

Any git repository works, even a brand-new one with no commits. Simmer never touches your current branch: it works on its own branches (`simmer/work` for code, `simmer/state` for its notes) in folders under `simmer-build/`.

```sh
mkdir csv2json && cd csv2json && git init
echo "GROQ_API_KEY=gsk_your_key" > .env
echo "OPENROUTER_API_KEY=sk-or-your_key" >> .env    # optional
echo ".env" >> .gitignore
```

Keys can also come from your shell environment. `.env` must stay out of git: Simmer's key scanner checks what it commits, but it cannot unpublish a key you pushed yourself.

## 3. Open the app

```sh
npx simmer-cli
```

The app takes the whole terminal window. You type in the box at the bottom; the history above scrolls with the mouse wheel or PgUp/PgDn, and Esc jumps back to the bottom. Type `/` to see every command.

Type `/init`. It writes `simmer/config.yml` with safe defaults: the `free_only` policy (no paid calls, ever), caps on attempts and tokens, and `private_code: false`, so every free tier you have a key for is used, OpenRouter's free models included. Some of them may train on what you send; for code you want to keep private, set `private_code: true`.

## 4. Say what you want

Type it in plain words, for example:

```
a CLI that converts CSV files to JSON
```

A model scopes it first and shows you three lists: what the first version includes, what waits for later, and what is never built (anything that needs real payments, a brand's name or assets, and so on). Then it asks up to three questions that matter for this project. Type an answer, or press Enter to take the default in brackets.

Then the planner writes the stories, each small enough for one attempt, and the acceptance tests for each. The tests are written **before** any code and are **frozen**: nothing that writes code can change them. The plan is on `simmer/state` (`simmer-build/state/spec.md`, `stories.json`) and the tests are in `simmer-build/work/tests/acceptance/`. Read a few; they are what "done" means.

For anything more than a toy, write a [recipe](recipes.md) instead of one line: `simmer recipe` creates `RECIPE.md`, and `/plan` with no idea reads it.

## 5. Approve and build

Type `/start`. It prints an estimate, always a range with a confidence label (low until something has been measured), and approves the plan. Type `/run` to build.

Each attempt is one line: the story, the model, and the stage (asking the model, checking the patch, installing, testing). A passing story becomes a commit on `simmer/work`. When a rate limit is hit, the live line counts down to the moment quota comes back, and the build carries on by itself.

A story that fails goes up the ladder: a retry with the failing test output, a stronger model, a split into two smaller stories, and finally **parked** with the reason. Stories that do not depend on it keep going.

## 6. Leave it, come back to it

- **Leave:** press Ctrl-C twice, or type `/quit`. The build keeps running in the background, even if you close the terminal.
- **Come back:** run `npx simmer-cli` in the same folder. The app says a build is running, shows what it did while you were away, and follows it live.
- **Stop:** press Esc or type `/stop` in the app, or run `npx simmer-cli stop` from any terminal. The build stops after its current step, so no work is cut off halfway.

<p align="center"><img src="screenshots/app-reattach.png" alt="The app reopened on a build that kept running in the background: it says so, replays the attempts so far (four stories passed), and shows the current wait for quota" width="760"></p>

Useful commands while it runs, or after:

| Command      | What it shows                                                         |
| ------------ | --------------------------------------------------------------------- |
| `/status`    | the dashboard: stories, quota per model, the estimate, what needs you |
| `/log`       | everything that happened, in order                                    |
| `/story S03` | one story: its tests, every attempt, the last failure                 |
| `/eta`       | how much is left, as a range                                          |
| `/retry S03` | put a parked story back in the queue                                  |
| `/skip S03`  | park a story yourself and move on                                     |

## 7. When it needs you

The status line and `/status` say **Blocked: needs you** when a parked story blocks the stories after it. `/story S01` shows each attempt and the failing test. Common causes:

- **The test is wrong.** Planners sometimes write tests that no code can pass. If two different models failed the same assertion, Simmer parks the story as "the test may be wrong". Fix the test in `simmer-build/work`, commit it there, then `/retry S01`.
- **The story is too big for a free model.** Split it by hand in the plan, or `/skip` it and finish it yourself.
- **The plan is off.** Make a new one: `/plan` with a clearer request, or a recipe.

## 8. Take the code

Everything that passed is on the `simmer/work` branch:

```sh
git log --oneline simmer/work
git merge simmer/work            # or open a pull request from it
```

`simmer report` prints the morning report: what passed, what was parked and why, what it cost (nothing, on `free_only`), and a note that the code was written with AI assistance.

## 9. Overnight on GitHub Actions

Once you trust it, the same build can run in your GitHub repository while you sleep, waking itself when quota comes back:

```sh
npx simmer-cli init                       # writes .github/workflows/simmer-tick.yml
gh secret set GROQ_API_KEY
gh secret set SIMMER_DISCORD_WEBHOOK      # optional: a message when the night ends
npx simmer-cli doctor                     # checks pins, permissions and secrets
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start
```

Each run is one short tick. Keys live only in the job that asks the model; tests run in a separate job with no secrets and no network; only the last job can write, and only to Simmer's own branches. In the morning there is a draft pull request. See [configuration.md](configuration.md) for every setting and [threat-model.md](threat-model.md) for why the jobs are split.
