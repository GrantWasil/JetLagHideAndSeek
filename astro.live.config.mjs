// @ts-check
import { fileURLToPath } from "node:url";

import react from "@astrojs/react";
import { defineConfig } from "astro/config";

import { writeHeaders } from "./scripts/live-headers.mjs";

export default defineConfig({
    srcDir: "./src/live",
    outDir: "./dist-live",
    publicDir: "./public-live",
    base: "/",
    vite: {
        resolve: {
            alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
        },
    },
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
