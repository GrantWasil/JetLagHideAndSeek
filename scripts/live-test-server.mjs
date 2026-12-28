import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

export async function startWorker(scratch, requestedPort, signal) {
    const port = requestedPort ?? (await freePort());
    const empty = join(scratch, ".env");
    writeFileSync(empty, "");
    const inspector = await freePort();
    signal?.throwIfAborted();
    const output = [];
    const child = spawn(
        join(ROOT, "node_modules/.bin/wrangler"),
        [
            "dev",
            "--local",
            "--env-file",
            empty,
            "--ip",
            "127.0.0.1",
            "--port",
            String(port),
            "--inspector-port",
            String(inspector),
            "--persist-to",
            join(scratch, "state"),
            "--show-interactive-dev-session=false",
            "--log-level",
            "warn",
        ],
        {
            cwd: ROOT,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
            env: {
                PATH: process.env.PATH,
                HOME: scratch,
                XDG_CONFIG_HOME: join(scratch, "config"),
                WRANGLER_SEND_METRICS: "false",
                CI: "true",
                NO_COLOR: "1",
            },
        },
    );
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    const exited = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
    });
    const stop = async () => {
        if (child.pid && child.exitCode === null && child.signalCode === null)
            process.kill(-child.pid, "SIGTERM");
        await exited;
    };
    signal?.addEventListener("abort", stop, { once: true });
    const base = `http://127.0.0.1:${port}`;
    for (
        let attempt = 0;
        attempt < 120 && child.exitCode === null && !signal?.aborted;
        attempt++
    ) {
        try {
            const response = await fetch(`${base}/api/games`);
            await response.arrayBuffer();
            if (response.status === 405) {
                return {
                    base,
                    stop,
                    exited,
                    log: () => Buffer.concat(output).toString(),
                };
            }
        } catch {
            await sleep(500);
            continue;
        }
        await sleep(500);
    }
    await stop();
    throw new Error(
        `wrangler dev did not start\n${Buffer.concat(output).toString()}`,
    );
}

if (import.meta.main) {
    const controller = new AbortController();
    const { signal } = controller;
    // Not once: a repeated Ctrl+C would kill this process before it cleans up.
    process.on("SIGINT", () => controller.abort());
    process.on("SIGTERM", () => controller.abort());
    const scratch = mkdtempSync(join(tmpdir(), "live-browser-"));
    try {
        const port = Number(process.argv[2]);
        const server = await startWorker(scratch, port, signal);
        await server.exited;
    } catch (error) {
        if (!signal.aborted) throw error;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}
