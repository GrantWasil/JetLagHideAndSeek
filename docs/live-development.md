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

The setup and play suites use test pages with map tiles replaced. The play suite can advance the clock and simulate the other team. The API checks run the Worker with a temporary database and include a real minute of hiding time. They also cover simultaneous games, the public directory, planned dates, restarts and expiry.

The game suite builds the live app and runs WebKit and Chromium against a disposable local Worker. Each browser runs a four-player round with a real countdown, private map trials, a stale confirmation, an edited answer, a photo and a role swap. A separate two-phone check uses a real minute for hiding and another for Move. It checks that ignoring an answer stays private after a reload, Tiny Home preserves the radius of earlier answers, Move clears old evidence and the seeker never gets a locked stop. Other cases cover lost responses, clipboard denial, disabled storage, bad invites and rejoining. The local development command builds the live bundle, then runs Wrangler in local mode.

Open the local address printed by Wrangler. Use separate browser profiles for the two teams. Create a one-minute practice game, then join twice per side. Confirm one lock, try two different private map previews, send one question and send a reply from the other team. Confirm the catch and swap. Refresh each phone and check the role and first-round time. Disable the connection for one player and check that returning to the page updates the game. Include one photo reply sent from each kind of phone.

Create a second game and start it. Confirm that the first game keeps its own round and still opens from its link. Open `/api/directory` at the local address and confirm that it lists only games with a public name.

## Hosting

Choose a separate personal [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) account with a workers.dev subdomain. [SQLite-backed Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) store each game's data separately. One more holds the public directory. This test app uses the existing Free plan and needs no paid features. Review the [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/) before inviting a large group. Anyone who can reach the site can create a game. Traffic from other games and other Workers in the same account counts against shared allowances. If the account passes a daily Durable Objects limit, games can fail until it [resets at 00:00 UTC](https://developers.cloudflare.com/durable-objects/platform/pricing/).

1. Authenticate Wrangler with a token scoped only to the intended personal account. Export `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in a private shell. Check the destination using `pnpm exec wrangler whoami`. Avoid deploying with default credentials on a shared work machine.
2. Check for a name collision before your first deployment. `wrangler.jsonc` selects `denver-hide-seek-test`. Stop if that name belongs to another app.
3. Run `pnpm run build:live`, then `pnpm exec wrangler deploy --dry-run`. Confirm that Wrangler reads the live asset directory and lists the `GAMES` and `DIRECTORY` bindings.
4. Deploy with `pnpm exec wrangler deploy`. This command publishes code and static assets. It will update an existing Worker with the configured name. To enable push on first deployment, include the secrets file described below in that same command.
5. On the HTTPS address, check a new game in separate profiles. Make sure push notifications work on the actual devices before relying on them. Protect access to both invitations. Anyone with one can act for that team.

### Update an existing deployment

Deploy between rounds. If the previous version already supported play days but didn't show when the game expires, reload open tabs after the update. That client rejects the new `expiresAt` field and may say “Can't reach the game” after a successful action. Reload to check the saved round before trying again. Games without a calendar keep their original response format.

When introducing **Spaced Rail + Bus**, reload open tabs before joining a game that uses it. Earlier clients reject `suggestion.start = "spaced"`. This release still opens manual games and both trip-based methods. Workers from before this release cannot read saved spaced games. While any of those games are in use, only roll back to a Worker that supports `spaced`.

The public directory adds a second Durable Object class. In `wrangler.jsonc`, migration `v1` created `Game` and `v2` creates `GameDirectory`. The first `wrangler deploy` that includes `v2` applies it. Cloudflare [does not allow a gradual deployment](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/) for this change.

1. Keep the Worker name, both classes, both bindings and both migration entries. Existing games are stored under `GAMES`. A migration that deletes `Game` erases them.
2. Keep the current VAPID key pair. A deploy without `--secrets-file` leaves the stored secrets alone, so phones stay subscribed.
3. Run the local checks and the dry run, then deploy with `pnpm exec wrangler deploy`.
4. Open a game created before the update from its original link. Confirm that its board, round and alerts still work, and that `/api/directory` leaves it out.
5. Create a named test game. Confirm that `/api/directory` lists it, then start a round and check that its status changes to `playing`.

If you add another class later, give its migration a new tag and use `new_sqlite_classes`. The Free plan [supports only SQLite-backed classes](https://developers.cloudflare.com/durable-objects/platform/limits/).

**You can't roll back past `v2`.** Cloudflare [blocks a rollback across a Durable Object class change](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). If the update has a problem, fix the code and deploy again with both classes, both bindings and the full migration list. A rollback between two later versions changes the code and leaves stored games as they are, so the older code must be able to read them.

## Notifications

The visible game updates independently of notification settings. Generating a VAPID key pair once lets a supported browser subscribe for alerts while the app is in the background.

Choose a contact URI for the push service, such as the HTTPS address of the test site. Set `CONTACT_URI` to that value. The command creates a private file in your home directory. It refuses to overwrite an existing pair.

```sh
node worker/create-push-keys.mjs "$CONTACT_URI"
pnpm exec wrangler deploy --secrets-file "$HOME/.denver-hide-seek-push.json"
```

Keep secrets out of the repository. Use `wrangler deploy --secrets-file` with a private JSON file containing `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`. The subject is an HTTPS contact URL or a mailto URI. [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/) retain these bindings for later code-only releases. Regenerating the key pair requires existing devices to subscribe again.

An alert has a short title, such as "New question", and a random device ID. It does not include the game's name, the question or the answer. The Worker sends each alert once, and the push service can drop it after 10 minutes. Players should keep the game open if they can't miss an update.

## Data and privacy

### Public information

Anyone who can reach the site can read `/api/directory`. For each game created with a public name, it returns the name, a listing ID and whether the game is waiting, playing or between rounds. The listing ID is a hash of the game ID and cannot open the game. Dates, stops, players and team links stay out of the list. Games without a public name never appear, including those created before the directory existed. Their original links work until they expire.

### Team links

A team link ends in `#join=`, the game ID and a secret token. The browser does not send that part when it requests the page, and the app removes it from the address bar. The app then sends the token in the `Authorization` header.

There are no accounts. Anyone with the link can see that team's view, act for the team and open every photo, on any number of phones. A link cannot be revoked or replaced, so a leaked link works until the game expires.

Tapping an alert opens `/#notice=` with the device ID. That ID stands for one game and team in that browser. It stays in the browser when the page loads and gives no access without the saved team link.

### Saved data

| Place                 | What it holds                                                                                                                                                              | When it is removed                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `Game`, one per game  | Hashes of both tokens, settings, dates, boards, rounds, locked stops, questions, replies, display names, photos, alert subscriptions and a record of each confirmed action | 21 days after creation                                       |
| `GameDirectory`       | Listing ID, public name, status, update number and expiry time                                                                                                             | When the game expires                                        |
| Browser local storage | One team link per game, and both links for a new game until the phone opens one of them                                                                                    | When the player leaves the game or opens it after it expires |
| Browser local storage | Display name, device ID and alert choice for each game                                                                                                                     | When the browser's site data is cleared                      |
| Open tab              | The open game's link                                                                                                                                                       | When the tab closes                                          |
| Open page             | Private trials and draft questions                                                                                                                                         | When the page reloads or the teams swap                      |

A browser can hold links to several games. Opening another game leaves the earlier ones and their alerts in place. Opening the other team's link for the same game replaces the first link. Anyone using that browser profile has the same access as the player.

API responses are marked `no-store`. The service worker handles alerts only, so the app keeps no offline copy of a game.

The app and the Worker contain no analytics or logging code. Cloudflare can still log requests. [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) is on by default for new Workers, and `wrangler.jsonc` does not set it. Check the setting in the dashboard. A log entry includes the request's URL and headers. Cloudflare hides authorization headers and URL parts that look like IDs. Its rules can miss some values, and entries can include IP addresses.

### Expiry

Games expire 21 days after creation. Playing or editing dates does not extend them. The Worker erases the game data and keeps an expiry marker. Before creation the app estimates expiry from the phone's clock. After creation, players can see the server's expiration time in **Game**. A warning lets them test a future date even if the game will expire before that day's planned end.

### Sources and limits

The map uses [OpenStreetMap standard tiles](https://operations.osmfoundation.org/policies/tiles/) as players pan and zoom. Do not prefetch the region. The heading font is the unmodified Latin 700 WOFF2 from [Fontsource Poppins 5.3.1](https://www.npmjs.com/package/@fontsource/poppins/v/5.3.1). Its [SIL Open Font License](../public-live/live/poppins-OFL.txt) ships with the app.

See the [data guide](denver-geography.md) for coverage, limitations, source attribution and refresh steps. In production, keep the app and its assets on the same origin, use HTTPS, and avoid logging authorization headers, invitation fragments, precise locations, push subscriptions or photo data. Photos are visible to anyone holding either invitation, including after the teams swap. The app removes original image metadata before upload. Check the image itself for personal information.

Allow up to 100 questions per round and one JPEG per answer (480 KiB and 1,280 pixels on the longer side). The most recent 20 alert subscriptions per team receive pushes. These limits apply to the test app.

Players handle card rules and curses separately, and enter bonuses and penalties themselves. The app takes rests and overdue answers out of the score. [Suggested stops](adr/0015-suggest-hiding-stops.md) are spread by distance unless the host picks a trip-based list. Those lists and **Reach** use scheduled trips and approximate walks. Players need to check accessibility, pedestrian routes and live service disruptions.
