import { resolve } from "node:path";

import { defineConfig, devices } from "@playwright/test";
import game from "tests/live-game.playwright.config";

const server = game.webServer;
if (!server || Array.isArray(server))
    throw new Error("Expected one local Worker");

const desktop = {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 960 },
};
const phone = { ...devices["Pixel 7"], trace: "on" as const };
const shared = {
    dependencies: ["doctor"],
    testDir: resolve("tests"),
    testMatch: "live-game.e2e.ts",
    use: phone,
};

export default defineConfig({
    ...game,
    testMatch: "denver.e2e.ts",
    use: {
        ...game.use,
        channel: "chrome",
        headless: true,
        launchOptions: { chromiumSandbox: true },
    },
    webServer: { ...server, cwd: process.cwd(), reuseExistingServer: false },
    projects: [
        { name: "doctor", grep: /check the empty game/, use: desktop },
        {
            name: "host",
            grep: /spaced board/,
            dependencies: ["doctor"],
            use: desktop,
        },
        { ...shared, name: "directory", grep: /two games on the real list/ },
        { ...shared, name: "round", grep: /four independent players/ },
        { ...shared, name: "zones", testMatch: "live-zones.e2e.ts" },
    ],
});
