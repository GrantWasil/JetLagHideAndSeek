import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.LIVE_GAME_PORT ?? 4345);
const baseURL = `http://127.0.0.1:${port}/`;

export default defineConfig({
    testDir: ".",
    testMatch: [
        "live-game.e2e.ts",
        "live-alert-routing.e2e.ts",
        "live-zones.e2e.ts",
    ],
    outputDir: "../test-results/live-game",
    timeout: 130_000,
    expect: { timeout: 12_000 },
    reporter: [["list"]],
    use: {
        baseURL,
        timezoneId: "America/Denver",
        reducedMotion: "reduce",
        trace: "off",
    },
    projects: [
        { name: "iphone", use: devices["iPhone 13"] },
        { name: "android", use: devices["Pixel 7"] },
    ],
    webServer: {
        command: `node scripts/live-test-server.mjs ${port}`,
        cwd: "..",
        url: baseURL,
        timeout: 100_000,
        gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
});
