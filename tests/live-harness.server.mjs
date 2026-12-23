import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import {
    dirname,
    extname,
    isAbsolute,
    join,
    normalize,
    relative,
    resolve,
    sep,
} from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "astro";

const root = fileURLToPath(new URL("..", import.meta.url));
const app = join(root, "src/live/App");

function target(source, importer) {
    const path = source.split("?")[0].replace(/\.tsx$/, "");
    if (isAbsolute(path)) {
        return path.startsWith(root) ? path : join(root, path);
    }
    return importer ? resolve(dirname(importer.split("?")[0]), path) : path;
}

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

export async function startLiveHarness(screen, port) {
    const buildRoot = join(
        root,
        "node_modules/.cache",
        `live-${screen}-${port}`,
    );
    const outDir = join(buildRoot, "dist");
    const harness = join(root, `tests/live-${screen}-harness.tsx`);
    await build({
        root: buildRoot,
        configFile: relative(buildRoot, join(root, "astro.live.config.mjs")),
        srcDir: join(root, "src/live"),
        publicDir: join(root, "public-live"),
        outDir,
        logLevel: "warn",
        vite: {
            plugins: [
                {
                    name: `live-${screen}-harness`,
                    enforce: "pre",
                    resolveId(source, importer) {
                        return target(source, importer) === app
                            ? harness
                            : null;
                    },
                },
            ],
        },
    });

    createServer((request, response) => {
        const path = decodeURIComponent(
            new URL(request.url ?? "/", "http://x").pathname,
        );
        let file = normalize(join(outDir, path));
        if (file !== outDir && !file.startsWith(outDir + sep)) {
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
        console.log(`live ${screen} harness on http://127.0.0.1:${port}/`);
    });
}
