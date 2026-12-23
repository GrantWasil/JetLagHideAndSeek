import { afterEach, describe, expect, test, vi } from "vitest";

import type { Action } from "@/live/api";
import { createClient, ending, type Result, TIMEOUT_MS } from "@/live/client";

import { board, FakeServer, GAME_ID, invites } from "./live-session-fixtures";

type Reply = { status?: number; body?: unknown; text?: string; type?: string };

function serve(reply: Reply | ((url: string, init: RequestInit) => Reply)) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
            calls.push({ url, init });
            const r = typeof reply === "function" ? reply(url, init) : reply;
            const text = r.text ?? JSON.stringify(r.body);
            return new Response(text, {
                status: r.status ?? 200,
                headers: { "Content-Type": r.type ?? "application/json" },
            });
        }),
    );
    return calls;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

const api = createClient();
const snapshot = new FakeServer().snapshot("a");

describe("requests", () => {
    test("the token travels only in the Authorization header", async () => {
        const calls = serve({ body: snapshot });
        const result = await api.snapshot(invites.a, {
            since: 3,
            phase: "hiding",
        });
        expect(result).toMatchObject({ ok: true, value: snapshot });
        const [{ url, init }] = calls;
        expect(url).toBe(`/api/games/${invites.a.gameId}?since=3&phase=hiding`);
        expect(url).not.toContain(invites.a.token);
        expect(new Headers(init.headers).get("Authorization")).toBe(
            `Bearer ${invites.a.token}`,
        );
        expect(init.credentials).toBe("omit");
        expect(init.cache).toBe("no-store");
    });

    test("a poll names the plan it has only when the game has one", async () => {
        const calls = serve({ body: { unchanged: true, serverNow: 5 } });
        const poll = { since: 3, phase: "lobby" } as const;
        await api.snapshot(invites.a, { ...poll, plan: 0 });
        await api.snapshot(invites.a, poll);
        const path = `/api/games/${invites.a.gameId}?since=3&phase=lobby`;
        expect(calls.map((call) => call.url)).toEqual([`${path}&plan=0`, path]);
    });

    test("a day's board is asked for by its key, with the token in the header", async () => {
        const calls = serve({ body: board });
        const path = `/api/games/${invites.a.gameId}/board`;
        const dated = await api.board(invites.a, undefined, "1-2027-01-02");
        expect(dated).toMatchObject({ ok: true });
        await api.board(invites.a, undefined, "1&key=2");
        await api.board(invites.a);
        expect(calls.map((call) => call.url)).toEqual([
            `${path}?key=1-2027-01-02`,
            `${path}?key=1%26key%3D2`,
            path,
        ]);
        for (const { init } of calls) {
            expect(new Headers(init.headers).get("Authorization")).toBe(
                `Bearer ${invites.a.token}`,
            );
        }
    });

    test("a key the game has moved past is a rejection, not an ending", async () => {
        serve({ status: 409, body: { error: "That day changed." } });
        const result = await api.board(invites.a, undefined, "0-2027-01-02");
        expect(result).toEqual({
            ok: false,
            failure: {
                kind: "rejected",
                status: 409,
                message: "That day changed.",
            },
        });
        expect(!result.ok && ending(result.failure)).toBeNull();
    });

    test("offline requests are not sent", async () => {
        const calls = serve({ body: snapshot });
        vi.stubGlobal("navigator", { onLine: false });
        expect(await api.snapshot(invites.a)).toEqual({
            ok: false,
            failure: { kind: "offline" },
        });
        expect(calls).toHaveLength(0);
    });

    test("a request that hangs times out", async () => {
        vi.useFakeTimers();
        vi.stubGlobal(
            "fetch",
            vi.fn(
                (_url: string, init: RequestInit) =>
                    new Promise((_, reject) =>
                        init.signal?.addEventListener("abort", () =>
                            reject(new DOMException("aborted", "AbortError")),
                        ),
                    ),
            ),
        );
        const pending = api.snapshot(invites.a);
        await vi.advanceTimersByTimeAsync(TIMEOUT_MS.poll);
        expect(await pending).toEqual({
            ok: false,
            failure: { kind: "timeout" },
        });
    });

    test("a dropped connection is a network failure", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw new TypeError("Failed to fetch");
            }),
        );
        expect(await api.board(invites.a)).toEqual({
            ok: false,
            failure: { kind: "network" },
        });
    });
});

describe("responses", () => {
    const request = {
        gameId: invites.a.gameId,
        tokens: { a: invites.a.token, b: invites.b.token },
        setup: board.setup,
    };

    const start: Action = {
        command: { type: "start", id: GAME_ID, expectedRevision: 0 },
    };
    const requests: [string, () => Promise<Result<unknown>>][] = [
        ["snapshot", () => api.snapshot(invites.a)],
        ["board", () => api.board(invites.a)],
        ["command", () => api.command(invites.a, start)],
        ["photo", () => api.photo(invites.a, "1-1")],
        ["subscribe", () => api.subscribe(invites.a, GAME_ID, {})],
        ["unsubscribe", () => api.unsubscribe(invites.a, GAME_ID)],
        ["create", () => api.create(request)],
    ];

    describe.each(requests)("%s", (_, ask) => {
        test.each([
            [401, { text: "<html>Sign in</html>", type: "text/html" }],
            [403, { text: "<html>Checking you</html>", type: "text/html" }],
            [404, { text: "<html>Not here</html>", type: "text/html" }],
            [404, { text: "" }],
            [404, { body: { error: { message: "Not found" } } }],
            [408, { text: "", type: "text/html" }],
            [409, { text: "<html>Conflict</html>", type: "text/html" }],
            [410, { text: "Gone", type: "text/plain" }],
            [403, { body: { error: "Forbidden", code: 1020 } }],
            [413, { body: { message: "Too large" } }],
            [425, { text: "Too early", type: "text/plain" }],
            [429, { text: "<html>Slow down</html>", type: "text/html" }],
            [429, { body: { error: "Too many requests." } }],
        ])("a %i the game didn't write is no answer", async (status, reply) => {
            serve({ status, ...reply });
            const result = await ask();
            expect(result).toEqual({
                ok: false,
                failure: { kind: "server", status },
            });
            expect(!result.ok && ending(result.failure)).toBeNull();
        });

        test.each([
            [401, "Open the game with a team invite.", 401],
            [403, "This invite does not belong to this game.", 403],
            [404, "This game does not exist.", 404],
            [409, "The planned dates changed.", null],
            [410, "This game has expired.", 410],
        ])("the game's own %i is a refusal", async (status, error, end) => {
            serve({ status, body: { error } });
            const result = await ask();
            expect(result).toEqual({
                ok: false,
                failure: { kind: "rejected", status, message: error },
            });
            expect(!result.ok && ending(result.failure)).toBe(end);
        });
    });

    test.each([
        [400, "Choose a date the transit schedule covers."],
        [403, "Cross-site requests are not allowed."],
        [409, "A different game already uses this id."],
        [410, "This game has expired."],
        [413, "The request is too large."],
    ])("the game's own %i refuses a creation", async (status, error) => {
        serve({ status, body: { error } });
        expect(await api.create(request)).toEqual({
            ok: false,
            failure: { kind: "rejected", status, message: error },
        });
    });

    test.each([
        [409, "The game changed. Check the latest state and try again."],
        [413, "The photo is larger than 480 KB."],
        [410, "This game has expired."],
    ])("a %i keeps the server's fixed message", async (status, error) => {
        serve({ status, body: { error } });
        const result = await api.snapshot(invites.a);
        expect(result).toEqual({
            ok: false,
            failure: { kind: "rejected", status, message: error },
        });
    });

    test("an overlong message falls back to plain wording", async () => {
        serve({ status: 409, body: { error: "x".repeat(500) } });
        expect(await api.snapshot(invites.a)).toMatchObject({
            failure: {
                message:
                    "The game changed. Check the latest state and try again.",
            },
        });
    });

    test("a server error is never a refusal", async () => {
        serve({ status: 503, body: { error: "Try again later." } });
        expect(await api.snapshot(invites.a)).toEqual({
            ok: false,
            failure: { kind: "server", status: 503 },
        });
        serve({ status: 502, text: "Bad gateway", type: "text/plain" });
        expect(await api.snapshot(invites.a)).toEqual({
            ok: false,
            failure: { kind: "server", status: 502 },
        });
    });

    test("endings are the statuses that close the game on this phone", () => {
        for (const status of [401, 403, 404, 410]) {
            expect(ending({ kind: "rejected", status, message: "" })).toBe(
                status,
            );
        }
        expect(
            ending({ kind: "rejected", status: 409, message: "" }),
        ).toBeNull();
        expect(ending({ kind: "server", status: 500 })).toBeNull();
    });

    test("bodies that don't match the contract are refused", async () => {
        serve({ text: "not json" });
        expect(await api.snapshot(invites.a)).toEqual({
            ok: false,
            failure: { kind: "invalid" },
        });
        serve({ body: { ...snapshot, extra: true } });
        expect(await api.snapshot(invites.a)).toMatchObject({ ok: false });
        serve({ body: { unchanged: true, serverNow: 5 } });
        expect(await api.snapshot(invites.a)).toMatchObject({ ok: false });
        expect(
            await api.snapshot(invites.a, { since: 0, phase: "lobby" }),
        ).toMatchObject({ ok: true, value: { unchanged: true } });
        serve({ body: { ...board, stops: [] } });
        expect(await api.board(invites.a)).toMatchObject({ ok: false });
    });

    test("the board is validated before it is used", async () => {
        serve({ body: board });
        const result = await api.board(invites.a);
        expect(result.ok && result.value.stops.length).toBe(board.stops.length);
    });

    test("photos must be JPEG within the size limit", async () => {
        serve({ text: "\xff\xd8\xff\xd9", type: "image/jpeg" });
        const ok = await api.photo(invites.a, "1-1");
        expect(ok.ok && ok.value.type).toBe("image/jpeg");
        serve({ text: "<svg/>", type: "image/svg+xml" });
        expect(await api.photo(invites.a, "1-1")).toMatchObject({ ok: false });
    });

    test("creation reports a new game and a safe replay, and checks the id", async () => {
        const calls = serve((_url, init) => ({
            status: 201,
            body: { gameId: JSON.parse(String(init.body)).gameId },
        }));
        expect(await api.create(request)).toMatchObject({
            ok: true,
            value: "created",
        });
        expect(
            new Headers(calls[0].init.headers).get("Authorization"),
        ).toBeNull();
        serve({ status: 200, body: { gameId: request.gameId } });
        expect(await api.create(request)).toMatchObject({
            ok: true,
            value: "replayed",
        });
        serve({
            status: 201,
            body: { gameId: invites.b.gameId.replace("0b", "1b") },
        });
        expect(await api.create(request)).toEqual({
            ok: false,
            failure: { kind: "invalid" },
        });
    });
});
