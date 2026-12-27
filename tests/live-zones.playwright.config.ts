import { defineConfig } from "@playwright/test";

import game from "./live-game.playwright.config";

export default defineConfig({
    ...game,
    testMatch: "live-zones.e2e.ts",
    outputDir: "../test-results/live-zones",
});
