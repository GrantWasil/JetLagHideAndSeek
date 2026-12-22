import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { startWorker } from "./live-test-server.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = new URL("../src/", import.meta.url);

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier.startsWith("@/")) {
            return nextResolve(
                new URL(`${specifier.slice(2)}.ts`, SRC).href,
                context,
            );
        }
        if (
            /^\.\.?\//.test(specifier) &&
            context.parentURL?.endsWith(".ts") &&
            !/\.\w+$/.test(specifier)
        ) {
            return nextResolve(`${specifier}.ts`, context);
        }
        return nextResolve(specifier, context);
    },
});

const api = await import("../src/live/api.ts");
const { createBoard, parseBoard, starterSetup } = await import(
    "../src/live/board.ts"
);
const { CATALOG_PATH, parseCatalog, serviceDay } = await import(
    "../src/live/transit.ts"
);
const { GPS_EXIF, JPEGS, jpegBytes, toBase64, withSegment } = await import(
    "../worker/live-api-fixtures.ts"
);

const assetCatalog = join(ROOT, "dist-live", CATALOG_PATH);
if (!existsSync(assetCatalog)) {
    mkdirSync(dirname(assetCatalog), { recursive: true });
    copyFileSync(join(ROOT, "public-live", CATALOG_PATH), assetCatalog);
}
const catalog = parseCatalog(JSON.parse(readFileSync(assetCatalog, "utf8")));
const setup = {
    ...starterSetup(catalog, "small", catalog.validFrom),
    hidingMinutes: 1,
};
const created = createBoard(catalog, setup);
assert.ok(created.ok, "sample setup must resolve to a board");
const expectedBoard = JSON.parse(JSON.stringify(created.board));
const eligible = expectedBoard.stops.map((stop) => stop.id);
const running = new Set(
    serviceDay(catalog, setup.date).stops.map((stop) => stop.id),
);
const start = catalog.stops.find(
    (stop) =>
        stop.mode === "rail" &&
        running.has(stop.id) &&
        !eligible.includes(stop.id),
);
const idleStop = catalog.stops.find((stop) => !running.has(stop.id));
assert.ok(start && idleStop, "sample date must have both kinds of stop");

const scratch = mkdtempSync(join(tmpdir(), "live-api-"));

function client(base) {
    return async (method, path, { token, body, headers = {} } = {}) => {
        const init = { method, headers: { ...headers } };
        if (token) init.headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) {
            init.headers["Content-Type"] ??= "application/json";
            init.body = typeof body === "string" ? body : JSON.stringify(body);
        }
        const response = await fetch(base + path, init);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const text = new TextDecoder().decode(bytes);
        let json;
        try {
            json = JSON.parse(text);
        } catch {
            json = undefined;
        }
        return {
            status: response.status,
            headers: response.headers,
            bytes,
            text,
            json,
        };
    };
}

let passed = 0;
async function check(name, run) {
    try {
        await run();
    } catch (error) {
        console.log(`not ok ${passed + 1} - ${name}`);
        throw error;
    }
    passed++;
    console.log(`ok ${passed} - ${name}`);
}

const token = () => randomBytes(32).toString("base64url");
const newGame = (overrides = {}) => ({
    gameId: randomUUID(),
    tokens: { a: token(), b: token() },
    setup,
    ...overrides,
});
const command = (type, expectedRevision, fields = {}) => ({
    id: randomUUID(),
    expectedRevision,
    type,
    ...fields,
});

function mentions(value, needle) {
    if (typeof value === "string") return value === needle;
    if (Array.isArray(value))
        return value.some((item) => mentions(item, needle));
    if (value !== null && typeof value === "object") {
        return Object.entries(value).some(
            ([key, item]) => key === needle || mentions(item, needle),
        );
    }
    return false;
}

function assertError(response, status, secrets = []) {
    assert.equal(response.status, status, response.text);
    assert.deepEqual(
        Object.keys(response.json ?? {}),
        ["error"],
        response.text,
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    for (const secret of secrets) assert.ok(!response.text.includes(secret));
}

function snapshotOf(response) {
    assert.equal(response.status, 200, response.text);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return api.snapshotSchema.parse(response.json);
}

function assertNoStation(response, stationId) {
    assert.ok(!mentions(response.json, "lock"), "seeker response has a lock");
    assert.ok(
        !mentions(response.json, stationId),
        "seeker response has the stop",
    );
    assert.ok(!response.text.includes('"stationId"'));
}

function winners(responses) {
    const won = responses.filter((response) => response.status === 200);
    assert.equal(won.length, 1, responses.map((r) => r.status).join(","));
    for (const response of responses) {
        if (response.status !== 200) assertError(response, 409);
    }
    return won[0];
}

function sameView(left, right) {
    const steady = (snapshot) => ({
        ...snapshot,
        view: { ...snapshot.view, serverNow: 0 },
    });
    assert.deepEqual(steady(left), steady(right));
}

function gameRoutes(call, gameId) {
    const at = (path = "") => `/api/games/${gameId}${path}`;
    const send = (tokenValue, body) =>
        call("POST", at("/commands"), { token: tokenValue, body });
    return { at, send };
}

async function firstRun(call) {
    const game = newGame();
    const other = newGame();
    const { gameId } = game;
    const { a: hider, b: seeker } = game.tokens;
    const secrets = [hider, seeker, other.tokens.a, other.tokens.b];
    const { at, send } = gameRoutes(call, gameId);
    const story = {};

    await check(
        "static paths are served by assets and never reach the API",
        async () => {
            const asset = await call("GET", CATALOG_PATH);
            assert.equal(asset.status, 200);
            assert.equal(asset.json.feedVersion, catalog.feedVersion);
            for (const [method, path] of [
                ["GET", "/nowhere"],
                ["POST", "/nowhere"],
                ["GET", "/api"],
                ["DELETE", "/games/x/commands"],
            ]) {
                const response = await call(method, path);
                assert.notEqual(response.status, 200, `${method} ${path}`);
                assert.equal(
                    response.json?.error,
                    undefined,
                    `${method} ${path}`,
                );
            }
            assertError(await call("GET", "/api/elsewhere"), 404);
        },
    );

    await check("create stores a game once and a retry gets 200", async () => {
        const first = await call("POST", "/api/games", { body: game });
        assert.equal(first.status, 201, first.text);
        assert.deepEqual(api.createdSchema.parse(first.json), { gameId });
        const retry = await call("POST", "/api/games", { body: game });
        assert.equal(retry.status, 200, retry.text);
        assert.deepEqual(retry.json, { gameId });
    });

    await check(
        "concurrent identical creates make exactly one game",
        async () => {
            const responses = await Promise.all(
                Array.from({ length: 4 }, () =>
                    call("POST", "/api/games", { body: other }),
                ),
            );
            const statuses = responses
                .map((response) => response.status)
                .sort();
            assert.deepEqual(statuses, [200, 200, 200, 201]);
        },
    );

    await check(
        "create refuses takeovers, bad setups and unsafe requests",
        async () => {
            const create = (body, options = {}) =>
                call("POST", `/api/games${options.query ?? ""}`, {
                    body,
                    ...options,
                });
            const takeover = { ...game, tokens: { a: token(), b: token() } };
            assertError(await create(takeover), 409, secrets);
            const reshaped = { ...game, setup: { ...setup, radiusMiles: 0.5 } };
            assertError(await create(reshaped), 409, secrets);
            const fresh = newGame();
            const shared = {
                ...fresh,
                tokens: { a: fresh.tokens.a, b: fresh.tokens.a },
            };
            assertError(await create(shared), 400, [fresh.tokens.a]);
            assertError(await create({ ...fresh, team: "a" }), 400);
            assertError(
                await create({ ...fresh, gameId: fresh.gameId.toUpperCase() }),
                400,
            );
            assertError(
                await create(fresh, { query: `?token=${fresh.tokens.a}` }),
                400,
                [fresh.tokens.a],
            );
            assertError(
                await create(fresh, {
                    headers: { "Content-Type": "text/plain" },
                }),
                400,
            );
            assertError(await create("{"), 400);
            assertError(
                await create(
                    JSON.stringify({ ...fresh, pad: "x".repeat(300_000) }),
                ),
                413,
            );
            assertError(
                await create(fresh, {
                    headers: { Origin: "https://evil.example" },
                }),
                403,
            );
            assertError(
                await create({
                    ...fresh,
                    setup: { ...setup, feedVersion: "old-feed" },
                }),
                409,
            );
            assertError(
                await create({
                    ...fresh,
                    setup: { ...setup, routeIds: ["no-such-route"] },
                }),
                400,
            );
            assertError(
                await create({
                    ...fresh,
                    setup: { ...setup, excludedStopIds: eligible },
                }),
                400,
            );
            const later = await call("POST", "/api/games", { body: fresh });
            assert.equal(
                later.status,
                201,
                "rejected attempts must not create the game",
            );
        },
    );

    await check(
        "every game route requires that game's own invite",
        async () => {
            for (const [method, path] of [
                ["GET", ""],
                ["GET", "/board"],
                ["POST", "/commands"],
                ["GET", "/photos/1-1"],
                ["POST", "/subscriptions"],
                ["DELETE", "/subscriptions"],
            ]) {
                assertError(await call(method, at(path)), 401);
            }
            assertError(
                await call("GET", at(), {
                    headers: { Authorization: `Basic ${hider}` },
                }),
                401,
            );
            assertError(
                await call("GET", at(), { token: hider.slice(1) }),
                401,
                secrets,
            );
            assertError(
                await call("GET", at(), { token: other.tokens.a }),
                403,
                secrets,
            );
            assertError(
                await call("GET", at("/board"), { token: other.tokens.b }),
                403,
                secrets,
            );
            assertError(
                await call("GET", `/api/games/${randomUUID()}`, {
                    token: hider,
                }),
                404,
                secrets,
            );
            assertError(
                await call("GET", "/api/games/not-a-game", { token: hider }),
                404,
            );
            assertError(
                await call("GET", at(`?token=${hider}`), { token: hider }),
                400,
                secrets,
            );
            assertError(
                await call("GET", at("/board?x=1"), { token: hider }),
                400,
            );
            assertError(await call("PUT", at(), { token: hider }), 405);
            assertError(
                await call("PATCH", at("/board"), {
                    token: hider,
                    body: setup,
                }),
                405,
            );
        },
    );

    await check(
        "both teams read the same frozen board the setup resolves to",
        async () => {
            const boards = await Promise.all(
                [hider, seeker].map((value) =>
                    call("GET", at("/board"), { token: value }),
                ),
            );
            for (const response of boards) {
                assert.equal(response.status, 200);
                assert.equal(response.headers.get("cache-control"), "no-store");
                assert.deepEqual(parseBoard(response.json), expectedBoard);
            }
            assert.equal(boards[0].text, boards[1].text);
            story.board = boards[0].text;
        },
    );

    await check(
        "both invites read one frozen start that is never a legal lock",
        async () => {
            const meeting = newGame({
                setup: { ...setup, startStopId: start.id },
            });
            for (const startStopId of [idleStop.id, "no-such-stop"]) {
                assertError(
                    await call("POST", "/api/games", {
                        body: { ...meeting, setup: { ...setup, startStopId } },
                    }),
                    400,
                );
            }
            const made = await call("POST", "/api/games", { body: meeting });
            assert.equal(made.status, 201, made.text);

            const { a, b } = meeting.tokens;
            const game = gameRoutes(call, meeting.gameId);
            const readBoards = () =>
                Promise.all(
                    [a, b].map((value) =>
                        call("GET", game.at("/board"), { token: value }),
                    ),
                );
            const boards = await readBoards();
            const { id, name, lat, lng, mode, direction } = start;
            for (const response of boards) {
                const { startStop, ...rest } = parseBoard(response.json);
                assert.deepEqual(startStop, {
                    id,
                    name,
                    lat,
                    lng,
                    mode,
                    ...(direction && { direction }),
                });
                assert.deepEqual(rest, {
                    ...expectedBoard,
                    setup: { ...expectedBoard.setup, startStopId: id },
                });
            }
            assert.equal(boards[0].text, boards[1].text);

            const hiding = snapshotOf(
                await game.send(a, { command: command("start", 0) }),
            );
            const lock = (stationId) =>
                game.send(a, {
                    command: command("lock", hiding.view.revision, {
                        stationId,
                    }),
                });
            const refused = await lock(id);
            assertError(refused, 409);
            assert.equal(
                refused.json.error,
                "That stop is not on this game's board.",
            );
            const locked = snapshotOf(await lock(eligible[0]));
            assert.equal(locked.view.lock?.stationId, eligible[0]);
            assertNoStation(
                await call("GET", game.at(), { token: b }),
                eligible[0],
            );
            for (const response of await readBoards())
                assert.equal(response.text, boards[0].text);
        },
    );

    await check(
        "views start in the lobby with roles from the invite and no push",
        async () => {
            const [a, b] = await Promise.all(
                [hider, seeker].map(async (value) =>
                    snapshotOf(await call("GET", at(), { token: value })),
                ),
            );
            if (a.applicationServerKey !== null) {
                throw new Error(
                    "Push is configured for this worker. Remove VAPID variables so tests never send a real push.",
                );
            }
            assert.equal(a.view.role, "hider");
            assert.equal(a.view.team, "a");
            assert.equal(b.view.role, "seeker");
            assert.equal(b.view.team, "b");
            assert.equal(a.view.phase, "lobby");
            assert.deepEqual(a.photoIds, []);
        },
    );

    await check(
        "only one of many concurrent starts wins and a retry repeats it",
        async () => {
            assertError(
                await send(seeker, { command: command("start", 0) }),
                409,
            );
            const starts = Array.from({ length: 5 }, () => ({
                command: command("start", 0),
            }));
            const responses = await Promise.all(
                starts.map((body) => send(hider, body)),
            );
            const won = snapshotOf(winners(responses));
            assert.equal(won.view.phase, "hiding");
            const body = starts[responses.findIndex((r) => r.status === 200)];
            const retry = snapshotOf(await send(hider, body));
            assert.equal(retry.view.revision, won.view.revision);
            assert.equal(retry.view.deadline, won.view.deadline);
            story.deadline = won.view.deadline;
            story.hiderRevision = won.view.revision;
        },
    );

    await check(
        "one concurrent lock wins and stays hidden from seekers",
        async () => {
            assertError(
                await send(hider, {
                    command: command("lock", story.hiderRevision, {
                        stationId: "no-such-stop",
                    }),
                }),
                409,
            );
            assertError(
                await send(seeker, {
                    command: command("lock", 1, { stationId: eligible[0] }),
                }),
                409,
            );
            const before = snapshotOf(
                await call("GET", at(), { token: seeker }),
            );
            const locks = eligible.slice(0, 4).map((stationId) => ({
                command: command("lock", story.hiderRevision, { stationId }),
            }));
            const responses = await Promise.all(
                locks.map((body) => send(hider, body)),
            );
            const won = snapshotOf(winners(responses));
            assert.equal(won.view.role, "hider");
            story.lock = locks[responses.findIndex((r) => r.status === 200)];
            const stationId = story.lock.command.stationId;
            assert.equal(won.view.lock?.stationId, stationId);
            story.hiderRevision = won.view.revision;
            const view = await call("GET", at(), { token: seeker });
            assertNoStation(view, stationId);
            const poll = await call(
                "GET",
                at(`?since=${before.view.revision}&phase=hiding`),
                { token: seeker },
            );
            assert.equal(poll.status, 200);
            assert.equal(api.pollSchema.parse(poll.json).unchanged, true);
            assertNoStation(poll, stationId);
            assertError(
                await call("GET", at("?since=1"), { token: seeker }),
                400,
            );
            assertError(
                await call("GET", at("?since=01&phase=hiding"), {
                    token: seeker,
                }),
                400,
            );
            story.seekerRevision = before.view.revision;
        },
    );

    await check(
        "subscriptions are per device and accept only known push services",
        async () => {
            const p256dh = Buffer.from([4, ...randomBytes(64)]).toString(
                "base64url",
            );
            const auth = randomBytes(16).toString("base64url");
            const deviceId = randomUUID();
            const subscription = {
                endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
                expirationTime: null,
                keys: { p256dh, auth },
            };
            const path = at("/subscriptions");
            const evil = {
                ...subscription,
                endpoint: "https://push.evil.example/x",
            };
            assertError(
                await call("POST", path, {
                    token: seeker,
                    body: { deviceId, subscription: evil },
                }),
                400,
            );
            assertError(
                await call("POST", path, {
                    token: seeker,
                    body: { deviceId: "phone", subscription },
                }),
                400,
            );
            for (let round = 0; round < 2; round++) {
                const saved = await call("POST", path, {
                    token: seeker,
                    body: { deviceId, subscription },
                });
                assert.deepEqual(api.okSchema.parse(saved.json), { ok: true });
            }
            const otherDevice = {
                deviceId: randomUUID(),
                subscription: {
                    ...subscription,
                    endpoint: `${subscription.endpoint}-2`,
                },
            };
            assert.equal(
                (await call("POST", path, { token: hider, body: otherDevice }))
                    .status,
                200,
            );
            for (let round = 0; round < 2; round++) {
                const removed = await call("DELETE", path, {
                    token: seeker,
                    body: { deviceId },
                });
                assert.deepEqual(removed.json, { ok: true });
            }
        },
    );

    await check(
        "photos are rejected on non-answers and when oversized",
        async () => {
            const ask = command("ask", story.seekerRevision, {
                question: {
                    kind: "manual",
                    text: "Photo of the nearest sign",
                    requestPhoto: true,
                },
            });
            assertError(
                await send(seeker, { command: ask, photo: JPEGS.baseline }),
                400,
            );
            const huge = "A".repeat(api.MAX_PHOTO_BASE64_LENGTH + 4);
            const answer = command("answer", story.hiderRevision, {
                questionSeq: 1,
                answer: { type: "unable" },
            });
            assertError(
                await send(hider, { command: answer, photo: huge }),
                413,
            );
            assertError(
                await send(hider, {
                    command: answer,
                    photo: "A".repeat(700_000),
                }),
                413,
            );
            const longNote = command("finish", 0, { by: "x".repeat(9000) });
            assertError(await send(seeker, { command: longNote }), 413);
        },
    );

    const wait = story.deadline - Date.now() + 1500;
    if (wait > 0) await sleep(wait);

    await check(
        "seeking starts at the deadline with no revision change",
        async () => {
            const poll = await call(
                "GET",
                at(`?since=${story.seekerRevision}&phase=hiding`),
                { token: seeker },
            );
            const snapshot = api.snapshotSchema.parse(poll.json);
            assert.equal(snapshot.view.phase, "seeking");
            assert.equal(snapshot.view.revision, story.seekerRevision);
            assertNoStation(poll, story.lock.command.stationId);
        },
    );

    await check(
        "only one of two simultaneous questions is accepted",
        async () => {
            const asks = [
                "Photo of the nearest sign",
                "Photo of the platform",
            ].map((text) => ({
                command: command("ask", story.seekerRevision, {
                    question: { kind: "manual", text, requestPhoto: true },
                }),
            }));
            const won = snapshotOf(
                winners(
                    await Promise.all(asks.map((body) => send(seeker, body))),
                ),
            );
            assert.equal(won.view.exchanges.length, 1);
            story.seekerRevision = won.view.revision;
            const hiderView = snapshotOf(
                await call("GET", at(), { token: hider }),
            );
            story.hiderRevision = hiderView.view.revision;
        },
    );

    await check(
        "a photo answer is stored once and served to both teams",
        async () => {
            story.answer = {
                command: command("answer", story.hiderRevision, {
                    questionSeq: 1,
                    answer: { type: "text", text: "Here it is" },
                }),
                photo: JPEGS.baseline,
            };
            const answered = snapshotOf(await send(hider, story.answer));
            assert.deepEqual(answered.photoIds, ["1-1"]);
            const replay = snapshotOf(await send(hider, story.answer));
            assert.equal(replay.view.revision, answered.view.revision);
            assert.deepEqual(replay.photoIds, ["1-1"]);
            const swapped = { ...story.answer, photo: JPEGS.progressive };
            assertError(await send(hider, swapped), 409);
            assertError(
                await send(hider, { command: story.answer.command }),
                409,
            );
            for (const value of [hider, seeker]) {
                const photo = await call("GET", at("/photos/1-1"), {
                    token: value,
                });
                assert.equal(photo.status, 200);
                assert.equal(photo.headers.get("content-type"), "image/jpeg");
                assert.equal(
                    photo.headers.get("x-content-type-options"),
                    "nosniff",
                );
                assert.equal(photo.headers.get("cache-control"), "no-store");
                assert.deepEqual(photo.bytes, jpegBytes("baseline"));
            }
            assertError(
                await call("GET", at("/photos/1-2"), { token: seeker }),
                404,
            );
            assertError(
                await call("GET", at("/photos/..%2Fboard"), { token: seeker }),
                404,
            );
            assertError(
                await call("GET", at("/photos/1-1"), { token: other.tokens.a }),
                403,
                secrets,
            );
            story.hiderRevision = answered.view.revision;
        },
    );

    await check("photos must be metadata-free JPEGs", async () => {
        const seekerView = snapshotOf(
            await call("GET", at(), { token: seeker }),
        );
        const ask = command("ask", seekerView.view.revision, {
            question: {
                kind: "radius",
                center: { lat: 39.75, lng: -105 },
                miles: 1,
            },
        });
        assert.equal((await send(seeker, { command: ask })).status, 200);
        const hiderView = snapshotOf(await call("GET", at(), { token: hider }));
        const reply = (photo) => ({
            command: command("answer", hiderView.view.revision, {
                questionSeq: 2,
                answer: { type: "code", code: "inside", note: "Near the stop" },
            }),
            photo,
        });
        const gps = toBase64(
            withSegment(jpegBytes("baseline"), 0xe1, GPS_EXIF),
        );
        assertError(await send(hider, reply(gps)), 400);
        assertError(
            await send(
                hider,
                reply(`data:image/jpeg;base64,${JPEGS.baseline}`),
            ),
            400,
        );
        assertError(
            await send(
                hider,
                reply(toBase64(new TextEncoder().encode("not a jpeg!!"))),
            ),
            400,
        );
        const answered = snapshotOf(
            await send(hider, reply(JPEGS.progressive)),
        );
        assert.deepEqual(answered.photoIds, ["1-1", "1-2"]);
    });

    await check(
        "swap keeps both links, reverses roles and hides the old stop",
        async () => {
            const seekerView = snapshotOf(
                await call("GET", at(), { token: seeker }),
            );
            const finished = snapshotOf(
                await send(seeker, {
                    command: command("finish", seekerView.view.revision),
                }),
            );
            assert.equal(finished.view.phase, "finished");
            const swapped = snapshotOf(
                await send(seeker, {
                    command: command("swap", finished.view.revision),
                }),
            );
            assert.equal(swapped.view.role, "hider");
            assert.equal(swapped.view.roundNumber, 2);
            assert.equal(swapped.view.phase, "lobby");
            assert.equal(swapped.view.history.length, 1);
            assert.equal(swapped.view.history[0].exchanges.length, 2);
            const stationId = story.lock.command.stationId;
            assert.ok(!mentions(swapped.view, stationId));
            const replayedLock = await send(hider, story.lock);
            const replayed = snapshotOf(replayedLock);
            assert.equal(replayed.view.role, "seeker");
            assertNoStation(replayedLock, stationId);
            const oldHider = await call("GET", at(), { token: hider });
            assertNoStation(oldHider, stationId);
            for (const value of [hider, seeker]) {
                const photo = await call("GET", at("/photos/1-2"), {
                    token: value,
                });
                assert.deepEqual(photo.bytes, jpegBytes("progressive"));
            }
            story.views = await Promise.all(
                [hider, seeker].map(async (value) =>
                    snapshotOf(await call("GET", at(), { token: value })),
                ),
            );
        },
    );

    return { game, story };
}

async function secondRun(call, { game, story }) {
    const { a: hider, b: seeker } = game.tokens;
    const { at, send } = gameRoutes(call, game.gameId);

    await check(
        "board, rounds, photos and receipts survive a restart",
        async () => {
            const board = await call("GET", at("/board"), { token: seeker });
            assert.equal(board.text, story.board);
            const views = await Promise.all(
                [hider, seeker].map(async (value) =>
                    snapshotOf(await call("GET", at(), { token: value })),
                ),
            );
            sameView(views[0], story.views[0]);
            sameView(views[1], story.views[1]);
            const photo = await call("GET", at("/photos/1-1"), {
                token: hider,
            });
            assert.deepEqual(photo.bytes, jpegBytes("baseline"));
            const replay = snapshotOf(await send(hider, story.answer));
            assert.equal(replay.view.revision, views[0].view.revision);
            assert.deepEqual(replay.photoIds, ["1-1", "1-2"]);
            const poll = await call(
                "GET",
                at(`?since=${views[1].view.revision}&phase=lobby`),
                { token: seeker },
            );
            assert.equal(poll.json.unchanged, true);
            const retry = await call("POST", "/api/games", { body: game });
            assert.equal(retry.status, 200);
        },
    );
}

let worker;
let failed = false;
try {
    worker = await startWorker(scratch);
    const context = await firstRun(client(worker.base));
    await worker.stop();
    worker = await startWorker(scratch);
    await secondRun(client(worker.base), context);
    console.log(`all ${passed} checks passed`);
} catch (error) {
    failed = true;
    console.error(error);
    if (worker) console.error(`wrangler output:\n${worker.log().slice(-4000)}`);
} finally {
    await worker?.stop();
    rmSync(scratch, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
