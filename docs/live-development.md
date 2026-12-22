# Running the live test app

The live game runs at the root of its own Cloudflare Worker. GitHub Pages continues to serve the original standalone map. Running the original Astro preview alone cannot exercise shared games.

## Local rehearsal

Use Node 24 and pnpm. The [architecture decision](adr/0014-live-denver-rounds.md) describes which state each phone can see. The schedule and local geography files are in the repository. A clean build does not fetch a new feed or need credentials.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm exec vitest run
python3 -I -B scripts/test_import_rtd.py
python3 -I -B scripts/test_import_timetable.py
python3 -I -B scripts/test_import_lines.py
python3 -I -B scripts/test_import_roads.py
pnpm exec playwright install chromium webkit
pnpm run test:live:setup
pnpm run test:live:play
pnpm run test:live:api
pnpm run test:live:game
pnpm run dev:live
```

The Python tests use small example files. To also check that the published files rebuild byte for byte, set `RTD_ZIP` to the schedule archive for the [timetable files](denver-geography.md#travel-times) and [line paths](denver-geography.md#line-paths). Set `CDOT_HIGHWAYS` and `CDOT_ROADS` to the two downloads for the [road files](denver-geography.md#roads). Without these variables, the tests skip the rebuild checks.

The setup and play suites use test pages with map tiles replaced. The play suite can advance the clock and simulate the other team. The API checks run the Worker with a temporary database and include a real minute of hiding time.

The game suite builds the live app and runs WebKit and Chromium against a disposable local Worker. Each browser runs a four-player round with a real countdown, private map trials, a stale confirmation, an edited answer, a photo and a role swap. Other cases cover lost responses, clipboard denial, disabled storage, bad invites and rejoining. The local development command builds the live bundle, then runs Wrangler in local mode.

Open the local address printed by Wrangler. Use separate browser profiles for the two teams. Create a one-minute practice game, then join twice per side. Confirm one lock, try two different private map previews, send one question and send a reply from the other team. Confirm the catch and swap. Refresh each phone and check the role and first-round time. Disable the connection for one player and check that returning to the page updates the game. Include one photo reply sent from each kind of phone.

## Hosting

Choose a separate personal [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) account with a workers.dev subdomain. [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) store one game's data together. This test app uses the existing Free plan. Review the [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/) before inviting a large group. Anyone who can reach the site can create a game. Traffic from other games and other Workers in the same account counts against shared allowances.

1. Authenticate Wrangler with a token scoped only to the intended personal account. Export `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in a private shell. Check the destination using `pnpm exec wrangler whoami`. Avoid deploying with default credentials on a shared work machine.
2. Check for a name collision before your first deployment. `wrangler.jsonc` selects `denver-hide-seek-test`. Stop if that name belongs to another app.
3. Run `pnpm run build:live`, then `pnpm exec wrangler deploy --dry-run`. Confirm that Wrangler lists the live asset directory and the SQLite game class.
4. Deploy with `pnpm exec wrangler deploy`. This command publishes code and static assets. It will update an existing Worker with the configured name. To enable push on first deployment, include the secrets file described below in that same command.
5. On the HTTPS address, check a new game in separate profiles. Make sure push notifications work on the actual devices before relying on them. Protect access to both invitations. Anyone with one can act for that team.

## Notifications

The visible game updates independently of notification settings. Generating a VAPID key pair once lets a supported browser subscribe for alerts while the app is in the background.

Choose a contact URI for the push service, such as the HTTPS address of the test site. Set `CONTACT_URI` to that value. The command creates a private file in your home directory. It refuses to overwrite an existing pair.

```sh
node worker/create-push-keys.mjs "$CONTACT_URI"
pnpm exec wrangler deploy --secrets-file "$HOME/.denver-hide-seek-push.json"
```

Keep secrets out of the repository. Use `wrangler deploy --secrets-file` with a private JSON file containing `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`. The subject is an HTTPS contact URL or a mailto URI. [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/) retain these bindings for later code-only releases. Regenerating the key pair requires existing devices to subscribe again.

## Data and privacy

The map uses [OpenStreetMap standard tiles](https://operations.osmfoundation.org/policies/tiles/) as players pan and zoom. Do not prefetch the region. The heading font is the unmodified Latin 700 WOFF2 from [Fontsource Poppins 5.3.1](https://www.npmjs.com/package/@fontsource/poppins/v/5.3.1). Its [SIL Open Font License](../public-live/live/poppins-OFL.txt) ships with the app.

See the [data guide](denver-geography.md) for coverage, limitations, source attribution and refresh steps. In production, keep the app and its assets on the same origin, use HTTPS, and avoid logging authorization headers, invitation fragments, precise locations, push subscriptions or photo data. Games expire 21 days after creation. The Worker erases the game data and keeps an expiry marker. Photos are visible to anyone holding either invitation, including after the teams swap. The app removes original image metadata before upload. Check the image itself for personal information.

Allow up to 100 questions per round and one JPEG per answer (480 KiB and 1,280 pixels on the longer side). The most recent 20 alert subscriptions per team receive pushes. These limits apply to the test app.

Players handle card rules, bonuses and curses separately. Timings in the app are the unadjusted elapsed time. [Suggested stops](adr/0015-suggest-hiding-stops.md) use scheduled trips and approximate walks. Players need to check accessibility, pedestrian routes and live service disruptions.
