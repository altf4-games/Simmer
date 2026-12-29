# Configuration

Simmer reads `simmer/config.yml` from your default branch. Every key is optional; the values below are the defaults. A file that does not validate stops the tick with a message naming the key, rather than running with a guess.

```yaml
# Who pays.
#   free_only   never calls a paid API or a subscription (default)
#   free_first  free models first; paid models only after the free rungs of the ladder fail,
#               or when every free tier is exhausted and wait_vs_pay is pay_if_cheaper
#   paid_first  paid models first, free ones as a fallback
#   paid_only   paid models only
policy: free_only

# When every usable free model is out of quota: wait for the next reset, or pay (only if the
# policy allows paid models).
wait_vs_pay: wait

# Hard money caps in US dollars. Any policy other than free_only needs per_night_usd and
# total_usd above zero (unless only a Claude subscription is used). Checked in code against the
# worst-case cost of each call before it is sent.
budget:
  per_attempt_usd: 0
  per_story_usd: 0
  per_night_usd: 0
  total_usd: 0
  stop_at_fraction: 0.8 # stop paid calls and notify at 80% of any budget

caps:
  max_attempts_per_story: 6
  max_tokens_per_story: 400000
  max_tick_minutes: 20 # longest a model call, or one test run, may take
  max_total_retries: 300
  max_ticks_per_night: 80
  max_nights: 14
  max_open_prs: 1
  max_output_tokens: 8000
  max_split_depth: 1 # how many times a story may be split into two smaller ones

schedule:
  timezone: Asia/Kolkata # any IANA zone
  night_starts: '22:00'
  stop_before: '07:00' # the Claude subscription rests from here until night_starts; free models keep going

claude:
  mode: 'off' # off | local (see docs/claude.md)
  quiet_hours: ['00:00', '06:00']
  min_version: 2.1.128
  max_iterations_per_night: 20

privacy:
  private_code: false # true: never send code to providers that may train on inputs

providers:
  enabled: [] # provider ids to use; empty means every one with a key set

notify:
  relay_url: null # your deployed notify-worker, e.g. https://simmer-notify.<you>.workers.dev
```

`private_code` is `false` by default, so OpenRouter's free models and every other free tier with a key are used. Some of those providers may train on inputs; set it to `true` for code you want to keep private (fewer free models are then available).

## Secrets

Secrets are set with `gh secret set NAME` and never go in this file.

| Secret                                                      | Used by                                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, ... | the generate job, one key per tick; names come from `key_env` in the registry     |
| `SIMMER_PUSH_TOPIC`                                         | publish, for web push through your relay                                          |
| `SIMMER_NTFY_TOPIC`                                         | publish, for ntfy (public server unless the `SIMMER_NTFY_SERVER` variable is set) |
| `SIMMER_DISCORD_WEBHOOK`                                    | publish, for a Discord channel                                                    |

## Overriding the provider registry

`simmer/providers.yml` holds overrides for the built-in registry. An entry with the same `id` as a built-in provider replaces it completely; a new `id` adds a provider. See [registry.md](registry.md).

## Stopping

`simmer stop` sets the kill switch on the state branch; the next tick sees it and exits without doing anything. `simmer resume` clears it. Editing `kill_switch.stopped` in `state.json` on the `simmer/state` branch by hand does the same.
