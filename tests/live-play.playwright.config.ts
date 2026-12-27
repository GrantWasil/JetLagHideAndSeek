import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.LIVE_PLAY_PORT ?? 4331);

export default defineConfig({
    testDir: ".",
    testMatch: [
        "live-play.e2e.ts",
        "live-play-days.e2e.ts",
        "live-score.e2e.ts",
    ],
    outputDir: "../test-results/live-play",
    timeout: 90_000,
    fullyParallel: true,
    reporter: [["list"]],
    use: {
        baseURL: `http://127.0.0.1:${port}`,
        trace: "retain-on-failure",
    },
    webServer: {
        command: "node tests/live-play.server.mjs",
        cwd: "..",
        url: `http://127.0.0.1:${port}/`,
        env: { LIVE_PLAY_PORT: String(port), ASTRO_TELEMETRY_DISABLED: "1" },
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
    },
    projects: [
        {
            name: "phone-360",
            use: {
                browserName: "chromium",
                viewport: { width: 360, height: 640 },
                deviceScaleFactor: 2,
                isMobile: true,
                hasTouch: true,
            },
        },
        {
            name: "phone-390",
            use: {
                browserName: "chromium",
                viewport: { width: 390, height: 844 },
                deviceScaleFactor: 3,
                isMobile: true,
                hasTouch: true,
            },
        },
        {
            name: "desktop",
            use: {
                browserName: "chromium",
                viewport: { width: 1440, height: 900 },
            },
        },
        {
            name: "iphone-webkit",
            use: { ...devices["iPhone 13"] },
        },
    ],
});
