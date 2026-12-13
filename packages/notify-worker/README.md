# notify-worker

The web push relay. A browser opts in on the static page in `public/`, gets a random 128-bit topic id,
and the user stores that id as the `SIMMER_PUSH_TOPIC` repo secret. The publish job then calls
`POST /api/send` with the topic as a bearer token.

What it stores: the SHA-256 of each topic, the browser's push endpoint and its two public keys, and
hourly counters for rate limits. It never logs endpoints, and `POST /api/unregister` deletes a
subscription. Push services that answer 404 or 410 cause the row to be deleted.

The relay only sends to known push-service hosts (`PUSH_HOSTS` in `src/relay.ts`), so it cannot be
used to make requests to arbitrary URLs.

## Deploy (Cloudflare Workers free plan)

Run these from this folder, logged in with `npx wrangler login`:

```sh
npx wrangler d1 create simmer-notify          # copy the database_id into wrangler.toml
npx wrangler d1 migrations apply simmer-notify --remote
node -e "import('@simmer/core').then(async (c) => console.log(await c.generateVapidKeys()))" --conditions=source
                                              # or any VAPID generator; keep the private key secret
npx wrangler secret put VAPID_PRIVATE_KEY     # paste privateKey
# put publicKey into VAPID_PUBLIC_KEY and a mailto: or https: contact into VAPID_SUBJECT in wrangler.toml
pnpm deploy
```

Then set `notify.relay_url` in each repo's `simmer/config.yml` to the Worker's URL.

## Limits it enforces

20 sends an hour and 60 a day per topic, and 10 sign-ups an hour per IP address (hashed). Titles are
clipped to 120 characters and bodies to 1,000. Links must be `https://`.

## Platform notes

Chrome, Edge and Firefox on desktop and Android work. On iOS and iPadOS, web push needs 16.4 or later
and the page must be added to the Home Screen and opened from there; the page says so when it detects
iOS. If push does not work for someone, ntfy and Discord webhooks are the fallbacks.

## Without this Worker

If you do not want to run a relay at all, set `SIMMER_NTFY_TOPIC` (an ntfy topic name you pick) or
`SIMMER_DISCORD_WEBHOOK` instead. The draft pull request is always there as the last resort.
