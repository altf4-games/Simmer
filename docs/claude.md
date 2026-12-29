# Using Claude with Simmer

There are three ways Claude could do the work. This version of Simmer supports the first two.

## A. An Anthropic API key (recommended)

Add the key as a secret and allow paid models with a budget:

```sh
gh secret set ANTHROPIC_API_KEY
```

```yaml
policy: free_first            # or paid_first / paid_only
budget: { per_attempt_usd: 0.50, per_story_usd: 2, per_night_usd: 5, total_usd: 20 }
```

Simmer calls the Messages API directly, with no tools, from the generate job. It reads the `anthropic-ratelimit-*` headers on every response and the `retry-after` header on a 429, and waits accordingly. Set a monthly spend limit in the Anthropic Console as a second cap.

Prices for Claude Sonnet 5.6, Opus 5.6 and Haiku 5.5 in `registry/providers.yml` were read from Anthropic's pricing page on 2026-12-29. Check that page before you rely on them: prices change, and the money caps are only as right as the prices. A paid model with no price is never routed, because its worst-case cost cannot be computed. If your repo has its own `anthropic` entry in `simmer/providers.yml`, that entry replaces the built-in one, prices included.

Thinking is always on for Sonnet 5.6 and Opus 5.6. It is billed as output and counts towards `caps.max_output_tokens`, so raise that cap if answers come back cut off. The paid path has been tested against recorded and simulated answers, not yet with a live key.

According to Anthropic's help pages (read December 2026), some Max, Ultra and Team plans include monthly API credits that can be used with a key from a linked Console organization. If you have them, this mode can use them. Billing rules for this changed several times in 2026, so check the current page.

## B. Claude Code on your subscription, on your own machine

```yaml
policy: free_first
claude:
  mode: local
  quiet_hours: ["00:00", "06:00"]
  max_iterations_per_night: 20
```

```sh
npx simmer-cli run --local
```

Simmer starts the `claude` command you installed and signed in to yourself. It never reads, copies, logs or stores your Claude login: the child process gets only `PATH` and `HOME`, and finds its own login as it does when you type `claude`. It runs with file and search tools only (no shell, web or MCP), on a scratch copy of the work tree, with `--output-format json`. Its changes are turned back into a text patch that goes through the same path allowlist and content checks as any other patch, and tests then run separately in Docker with no network.

`doctor` and the runner refuse Claude Code versions older than `claude.min_version` (default 2.1.128, reported as the first version with the 2026 environment-leak fix; this version number is not yet verified).

Limits. A subscription has a rolling 5-hour session window and a weekly cap, shared with claude.ai and the desktop app. No machine-readable "remaining quota" is known, so Simmer reads limit messages such as "You've hit your session limit · resets 3:45pm", in your configured time zone. When the message cannot be parsed, it tries again 15 to 30 minutes later, with jitter. A weekly limit stops subscription use until the weekly reset. The exact wording and time zone of these messages are not verified; please report any message the parser misses.

Your morning. The session window starts with the first message, so the subscription runs only inside `quiet_hours`, and never between `stop_before` and `night_starts`. That keeps Simmer from using up the window you want when you wake.

What is unsettled. Anthropic's terms say plan limits assume "ordinary, individual usage", and that third-party products should use API keys. Running your own unmodified Claude Code is ordinary use; whether running it unattended through the night is "ordinary" is not something we can answer for you. If that matters to you, use mode A.

## C. A subscription token inside GitHub Actions (not supported)

This would put a long-lived subscription token in an agent process in CI, which is the pattern behind the 2026 key leaks, and carries the most policy risk. It is the first item on the project's cut list and is not built. Inside Actions, Simmer never routes work to a subscription, whatever the config says.
