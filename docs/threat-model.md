# Threat model

Last reviewed 2026-12-13. This covers Simmer as it runs in a user's own GitHub repository, the local mode, and the notification relay.

## What is worth stealing or breaking

- The user's LLM API keys, stored as repository secrets.
- A Claude subscription login, in local mode, which lives in Claude Code's own files on the user's machine.
- The repository: its default branch, its workflows, and anything else the Actions token can reach.
- The `simmer/state` and `simmer/work` branches.
- The user's money, when a paid policy is enabled.
- The relay's VAPID private key and its table of push subscriptions.

## Who attacks, and how

**Model output.** Every patch is untrusted. A model may be wrong, or it may have been steered by text in the repository, a dependency's README, or a test failure message. It can try to write a workflow file, print environment variables, read `/proc/self/environ`, add a package that does not exist yet, weaken a test, or traverse out of the repository.

**Dependencies.** A package the model asks for might be typosquatted, freshly registered under a hallucinated name, or carry an install script.

**Text in issues and pull requests.** Simmer does not read issues or pull request text. It is listed here because coding-agent actions that did were the main source of key leaks in 2026.

**A leaked log or artifact.** If a key ever appears in a log or artifact, anyone with read access to the repository can take it.

**Someone with the relay URL.** They can try to register floods of subscriptions, send to topics they guessed, or use the relay to make requests to other hosts.

**A runaway loop.** A model that keeps asking for more, a retry bug, or a slow drip of large requests can burn quota or money.

## Controls

| Threat                                                                 | Control                                                                                                                                                                                                                                                                                            | Where                                                       |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Patch writes a workflow, dotfile, control file or frozen test          | Path allowlist on every edit, checked in prepare and again in publish against a fresh checkout                                                                                                                                                                                                     | `core/src/edits/paths.ts`, `actions/src/stages/publish.ts`  |
| Patch prints env, reads `/proc`, calls out to the network              | Content rules on every patch; tests run with `--network none`, read-only root, all capabilities dropped, no secrets in the job                                                                                                                                                                     | `core/src/guards/patchContent.ts`, `actions/src/sandbox.ts` |
| Tests fork or run forever (including a test that runs the test runner) | Docker: pids, CPU, memory and time limits. Namespace sandbox (no Docker): process cap of the user's threads plus 512 and `timeout -s KILL`, both set inside the namespace so they hold if the caller dies; no memory cap. Test lint rejects acceptance tests that start `npm test`, vitest or jest | `actions/src/sandbox.ts`, `core/src/guards/testQuality.ts`  |
| Key leaks into an artifact or commit                                   | The generate job scans its own artifact for its own key in raw, base64, hex and truncated forms; publish scans every artifact and stops the chain on a hit; CI scans tracked files                                                                                                                 | `core/src/guards/keyScanner.ts`, `scripts/scan-keys.ts`     |
| Key and generated code in the same place                               | Generate holds one key and cannot run code; test runs code and holds nothing; publish writes and holds no key                                                                                                                                                                                      | `templates/workflows/simmer-tick.yml`                       |
| Hallucinated or hostile package                                        | Must exist on npm, be at least 90 days old, have at least 5,000 weekly downloads, not be GPL-family, no git or URL specifiers; installed with `--ignore-scripts`                                                                                                                                   | `core/src/guards/packages.ts`                               |
| Tag hijack of a third-party action                                     | Every action pinned to a full commit SHA; CI fails on an unpinned or unknown SHA                                                                                                                                                                                                                   | `scripts/check-pins.ts`, `simmer doctor`                    |
| Publish job pushes somewhere it should not                             | Git helper refuses any branch other than `simmer/state` and `simmer/work`, and never force-pushes; default branch protection is recommended by `doctor`                                                                                                                                            | `actions/src/git.ts`                                        |
| Denial of wallet                                                       | Worst-case cost checked before every paid call against per-attempt, per-story, per-night and total caps; stop at 80%; caps on attempts, tokens, ticks and nights; kill switch                                                                                                                      | `core/src/ledger/money.ts`, `core/src/loop/tick.ts`         |
| Claude login stolen through Simmer                                     | Simmer never opens Claude's credential files; the `claude` child gets only `PATH` and `HOME`; a test greps the source for credential paths                                                                                                                                                         | `actions/src/claudeLocal.ts`, `cli/test/cli.test.ts`        |
| Claude Code's own tools misused                                        | File and search tools only; shell, web and MCP denied; runs on a scratch copy; result goes back through the patch checks                                                                                                                                                                           | `core/src/providers/claudeCode.ts`                          |
| Relay used as an open proxy                                            | Sends only to known push-service hosts                                                                                                                                                                                                                                                             | `notify-worker/src/relay.ts`                                |
| Relay flooded                                                          | 10 sign-ups an hour per hashed IP; 20 sends an hour and 60 a day per topic                                                                                                                                                                                                                         | `notify-worker/src/relay.ts`                                |
| Relay database leaks                                                   | Only the SHA-256 of each topic is stored, so a copy of the table cannot send; endpoints are never logged or returned                                                                                                                                                                               | `notify-worker/src/store.ts`                                |

## What is not covered, plainly

- **The sandbox was checked on a hosted runner once.** On 2026-12-14 the `phase0-docker` workflow showed that `docker run --network none` has no network, a read-only root, a clean environment and working process and time limits on ubuntu-latest (`docs/verified-facts.md`). Runner images change; run it again after a major one.
- **No egress filtering in the generate job.** GitHub-hosted runners do not offer a way to restrict outbound traffic to the LLM host. The generate job does not run model output, which is the main defence.
- **Local mode is weaker.** On your own machine there is no separate job boundary between "has a key" and "runs tests". Tests still run in Docker with no network, but the process that calls the model runs as you.
- **Claude Code in local mode runs next to a signed-in session.** Its tools are restricted and it works on a copy, but it is an agent with file access on your machine. Use a dedicated machine or account if that matters to you.
- **The package gate is heuristic.** An old, popular, malicious package passes it.
- **The relay's push-host list is incomplete by design.** A browser that uses a push service not on the list cannot subscribe until the list is extended.

## If a key leaks

1. Revoke the key in the provider's console. Do this first; deleting the log is not enough.
2. Run `simmer stop` if the run has not already stopped itself.
3. Create a new key used only by Simmer, store it with `gh secret set`, and run `simmer resume`.
4. Check the provider's usage page for calls you did not make.
