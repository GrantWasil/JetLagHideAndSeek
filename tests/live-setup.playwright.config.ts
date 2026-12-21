import { defineConfig, devices } from "@playwright/test";

// Run: pnpm exec playwright test --config tests/live-setup.playwright.config.ts
const port = Number(process.env.LIVE_SETUP_PORT ?? 4329);

export default defineConfig({
    testDir: ".",
    testMatch: "live-setup.e2e.ts",
    outputDir: "../test-results/live-setup",
    timeout: 60_000,
    fullyParallel: true,
    reporter: [["list"]],
    use: {
        baseURL: `http://127.0.0.1:${port}`,
        trace: "retain-on-failure",
    },
    webServer: {
        command: "node tests/live-setup.server.mjs",
        cwd: "..",
        url: `http://127.0.0.1:${port}/`,
        env: { LIVE_SETUP_PORT: String(port), ASTRO_TELEMETRY_DISABLED: "1" },
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
    },
    projects: [
        {
            name: "desktop",
            use: {
                browserName: "chromium",
                viewport: { width: 1440, height: 900 },
            },
        },
        {
            name: "phone",
            use: {
                browserName: "chromium",
                viewport: { width: 390, height: 844 },
                deviceScaleFactor: 3,
                isMobile: true,
                hasTouch: true,
            },
        },
        {
            name: "small-phone",
            use: {
                browserName: "chromium",
                viewport: { width: 320, height: 568 },
                deviceScaleFactor: 2,
                isMobile: true,
                hasTouch: true,
            },
        },
        {
            name: "iphone-webkit",
            use: { ...devices["iPhone 13"] },
        },
    ],
});
