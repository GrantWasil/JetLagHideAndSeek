// @ts-check
import react from "@astrojs/react";
import { defineConfig } from "astro/config";

import { writeHeaders } from "./scripts/live-headers.mjs";

export default defineConfig({
    srcDir: "./src/live",
    outDir: "./dist-live",
    publicDir: "./public-live",
    base: "/",
    integrations: [
        react(),
        {
            name: "live-headers",
            hooks: { "astro:build:done": ({ dir }) => writeHeaders(dir) },
        },
    ],
    devToolbar: {
        enabled: false,
    },
});
