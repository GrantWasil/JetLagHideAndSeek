---
name: verify-denver
description: Verify the Denver Hide & Seek live web app on a local Cloudflare Worker with Playwright. Use for checking proposed stops and service, joining a game, timed rounds, or private map evidence and moves.
---

# Verify Denver Hide & Seek

Read the [feature map](features/README.md) and choose the journeys that cover the change. The shared game runs at `/` on its own Worker. `pnpm dev` serves the separate standalone map.

## Launch

Use Bash, Node 24, pnpm and Google Chrome. Run from the repository root. Install dependencies once. Build at the start of each verification session and again after changing the app. The doctor checks what the Worker serves against the files in `dist-live/`. It cannot detect a stale build on disk.

```sh
pnpm install --frozen-lockfile
pnpm run build:live
.agents/skills/verify-denver/scripts/verify host
```

Each command through [verify](scripts/verify) starts a fresh local Worker, runs the doctor, drives the chosen journey and exits. Wait for `READY http://127.0.0.1:4345/` and the named journey's passing result. `READY` alone only proves startup.

[Playwright](playwright.config.ts) runs sandboxed headless Chrome in Denver time. The [local server](../../../scripts/live-test-server.mjs) gives Wrangler a temporary home and database. Wrangler applies the Durable Object migrations in [wrangler.jsonc](../../../wrangler.jsonc). RTD data ships with the build. No account, team link or manual seed is needed.

The launcher refuses an occupied port. For a concurrent run, use a separate port, for example `LIVE_GAME_PORT=4446 .agents/skills/verify-denver/scripts/verify directory`. Finish building before launching either run. Both read `dist-live/`.

## Doctor

```sh
.agents/skills/verify-denver/scripts/verify doctor
```

Run this first if startup or a drive looks wrong. It starts its own instance and stops after the read-only check. Each journey repeats that check against its own server.

Require the checkout's built HTML, `GET /api/games` returning 405, and `GET /api/directory` returning 200 with an empty list. Chrome must show **Join game** and open **Create game** with **Game date** and **Suggest stops** ready. Any non-GET page request fails the doctor. Team access starts with a game's invitation.

## Drive

Run every applicable command. Use [the host test](denver.e2e.ts) for new steps. Scope **Create game** to `banner`, then `main`, then `alertdialog`. Give each player a new browser context.

```sh
.agents/skills/verify-denver/scripts/verify host
.agents/skills/verify-denver/scripts/verify directory
.agents/skills/verify-denver/scripts/verify round
.agents/skills/verify-denver/scripts/verify zones
```

Use [the existing game tests](../../../tests/live-game.e2e.ts) and [zone tests](../../../tests/live-zones.e2e.ts) for multiplayer actions. The setup and play component suites simulate state. Use the real Worker to prove persistence and privacy.

## Evidence

Each invocation prints its private directory under `test-results/verify-denver/`. Check `run.log` and the named journey under `results/`. A failure, skip or missing entry point leaves that path unverified.

- For `host`, compare the numbered screenshots and `.aria.txt` snapshots. Inspect `board.json` for the response statuses, date, size and sorted stop IDs submitted by the host and received by Team B.
- For `directory`, `round` and `zones`, inspect `trace.zip` for the triggering action, network event and resulting view. Traces can contain team links and credentials. Keep them private. Share only redacted evidence.
- Drive visible controls. Check mutations through a separate profile, reload or server read. For a preview or cancellation, check that no write went out. Keep the clock and game API real. Only external street tiles use a substitute image. These runs do not verify live street tiles, device push or the hosted site.

## Cleanup

Let the command exit, press Ctrl+C in its terminal, or send SIGTERM to the `verify` process you started. Playwright closes its browsers and stops its Worker. The server removes its scratch directory. Never kill by process name or clear another run's data.

After success or failure, check that the port was released and the printed directory still holds the log and captured evidence. A retry gets a new directory. Keep earlier evidence.
