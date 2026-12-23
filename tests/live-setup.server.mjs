import process from "node:process";

import { startLiveHarness } from "./live-harness.server.mjs";

await startLiveHarness("setup", Number(process.env.LIVE_SETUP_PORT ?? 4329));
