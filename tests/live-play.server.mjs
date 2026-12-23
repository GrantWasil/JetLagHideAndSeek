import process from "node:process";

import { startLiveHarness } from "./live-harness.server.mjs";

await startLiveHarness("play", Number(process.env.LIVE_PLAY_PORT ?? 4331));
