// Builds the live page with tests/live-setup-harness.tsx in place of
// src/live/App.tsx, then serves it on localhost for the setup e2e tests.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import {
    dirname,
    extname,
    isAbsolute,
    join,
    normalize,
    resolve,
} from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { build } from "astro";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "node_modules/.cache/live-setup-e2e");
const app = join(root, "src/live/App");
const harness = join(root, "tests/live-setup-harness.tsx");
const port = Number(process.env.LIVE_SETUP_PORT ?? 4329);

function target(source, importer) {
    const path = source.split("?")[0].replace(/\.tsx$/, "");
    if (isAbsolute(path)) {
        return path.startsWith(root) ? path : join(root, path);
    }
    return importer ? resolve(dirname(importer.split("?")[0]), path) : path;
}

await build({
    root,
    configFile: "astro.live.config.mjs",
    outDir,
    logLevel: "warn",
    vite: {
        plugins: [
            {
                name: "live-setup-harness",
                enforce: "pre",
                resolveId(source, importer) {
                    return target(source, importer) === app ? harness : null;
                },
            },
        ],
    },
});

const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".geojson": "application/json",
    ".webmanifest": "application/manifest+json",
};

createServer((request, response) => {
    const path = decodeURIComponent(
        new URL(request.url ?? "/", "http://x").pathname,
    );
    let file = normalize(join(outDir, path));
    if (!file.startsWith(outDir)) {
        response.writeHead(403).end();
        return;
    }
    try {
        if (statSync(file).isDirectory()) file = join(file, "index.html");
        statSync(file);
    } catch {
        response.writeHead(404).end("not found");
        return;
    }
    response.writeHead(200, {
        "content-type": types[extname(file)] ?? "application/octet-stream",
        "cache-control": "no-store",
    });
    createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1", () => {
    console.log(`live setup harness on http://127.0.0.1:${port}/`);
});
