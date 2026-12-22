import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

export async function writeHeaders(dir) {
    const page = await readFile(new URL("index.html", dir), "utf8");
    const hashes = new Set();
    for (const [, source] of page.matchAll(
        /<script\b[^>]*>([\s\S]*?)<\/script>/gi,
    )) {
        if (!source) continue;
        const hash = createHash("sha256").update(source).digest("base64");
        hashes.add(`'sha256-${hash}'`);
    }
    const policy = [
        "default-src 'self'",
        ["script-src 'self'", ...hashes].join(" "),
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' blob: data: https://tile.openstreetmap.org",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
    ].join("; ");
    const headers = `/*
  Content-Security-Policy: ${policy}
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
  X-Robots-Tag: noindex, nofollow

/live-sw.js
  Cache-Control: no-cache

/_astro/*
  Cache-Control: public, max-age=31536000, immutable
`;
    await writeFile(new URL("_headers", dir), headers);
}
