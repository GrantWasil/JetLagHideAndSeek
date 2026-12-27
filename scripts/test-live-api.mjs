import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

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
const { directorySchema } = await import("../src/live/directory.ts");
const { MAX_COMMAND_BYTES } = await import("../src/live/protocol.ts");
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
const published = JSON.parse(readFileSync(assetCatalog, "utf8"));
const catalog = parseCatalog(published);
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
        "retrying Randomize preserves the replacement and only that question can follow",
        async () => {
            const before = snapshotOf(
                await call("GET", at(), { token: seeker }),
            ).view;
            const question = {
                kind: "thermometer",
                catalogId: "thermometer-0.5",
                from: { lat: 39.75, lng: -105 },
                to: { lat: 39.74, lng: -105 },
            };
            const asked = snapshotOf(
                await send(seeker, {
                    command: command("ask", before.revision, { question }),
                }),
            ).view;
            const body = {
                command: command("answer", asked.revision, {
                    questionSeq: 3,
                    answer: { type: "randomize" },
                }),
            };
            assertError(
                await send(hider, { ...body, photo: JPEGS.baseline }),
                400,
            );
            const replaced = snapshotOf(await send(hider, body)).view;
            assert.equal(
                replaced.exchanges[2].reply.replacementId,
                "thermometer-3",
            );
            assert.deepEqual(
                snapshotOf(await send(hider, body)).view.exchanges,
                replaced.exchanges,
            );
            const next = (question) =>
                send(seeker, {
                    command: command("ask", replaced.revision, { question }),
                });
            assertError(await next(question), 409);
            const move = await send(hider, {
                command: command("move", replaced.revision, { minutes: 1 }),
            });
            assertError(move, 409);
            assert.match(move.json.error, /replacement/i);
            const required = snapshotOf(
                await next({
                    ...question,
                    catalogId: "thermometer-3",
                    to: { lat: 39.69, lng: -105 },
                }),
            ).view;
            assert.equal(
                required.exchanges[3].question.catalogId,
                "thermometer-3",
            );
            const veto = snapshotOf(
                await send(hider, {
                    command: command("answer", required.revision, {
                        questionSeq: 4,
                        answer: { type: "veto" },
                    }),
                }),
            ).view;
            assert.equal(veto.exchanges[3].reply.answer.type, "veto");
        },
    );

    await check(
        "both teams can review a rest and a replayed adjustment counts once",
        async () => {
            const before = snapshotOf(
                await call("GET", at(), { token: seeker }),
            ).view;
            const paused = snapshotOf(
                await send(seeker, {
                    command: command("pause", before.revision),
                }),
            ).view;
            assert.deepEqual(
                snapshotOf(await call("GET", at(), { token: hider })).view
                    .pauses,
                paused.pauses,
            );
            assertError(
                await send(seeker, {
                    command: command("ask", paused.revision, {
                        question: { kind: "manual", text: "Still resting?" },
                    }),
                }),
                409,
            );
            const resumed = snapshotOf(
                await send(hider, {
                    command: command("resume", paused.revision),
                }),
            ).view;
            assert.ok(resumed.pauses[0].endedAt >= resumed.pauses[0].startedAt);
            const bonus = {
                command: command("adjust", resumed.revision, {
                    roundNumber: 1,
                    reason: "Time Trap",
                    amount: { unit: "minutes", value: 5 },
                }),
            };
            const adjusted = snapshotOf(await send(hider, bonus)).view;
            assert.equal(adjusted.adjustments.length, 1);
            assert.deepEqual(
                snapshotOf(await send(hider, bonus)).view.adjustments,
                adjusted.adjustments,
            );
            assert.deepEqual(
                snapshotOf(await call("GET", at(), { token: seeker })).view
                    .adjustments,
                adjusted.adjustments,
            );
        },
    );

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
            assert.equal(swapped.view.history[0].exchanges.length, 4);
            assert.equal(
                swapped.view.history[0].adjustments[0].amount.value,
                5,
            );
            assert.equal(swapped.view.history[0].pauses.length, 1);
            assert.equal(
                swapped.view.history[0].exchanges[2].reply.replacementId,
                "thermometer-3",
            );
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

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const listingIdOf = (game) => sha256(game.gameId);
const publicList = new Map();

async function expectListed(call, changes, timeoutMs = 5000) {
    for (const [game, status] of changes) publicList.set(game, status);
    const expected = [...publicList]
        .map(([game, status]) => ({
            listingId: listingIdOf(game),
            name: game.publicName.trim(),
            status,
        }))
        .sort((a, b) => (a.listingId < b.listingId ? -1 : 1));
    const end = Date.now() + timeoutMs;
    for (;;) {
        const games = [];
        let query = "";
        for (;;) {
            const response = await call("GET", `/api/directory${query}`);
            assert.equal(response.status, 200, response.text);
            const page = directorySchema.parse(response.json);
            games.push(...page.games);
            if (page.next === null) break;
            assert.equal(page.games.length, 50);
            query = `?after=${page.next}`;
        }
        if (isDeepStrictEqual(games, expected)) return;
        if (Date.now() > end) assert.deepEqual(games, expected);
        await sleep(50);
    }
}

function editStorage(className, name, run) {
    const dir = join(
        scratch,
        "state/v3/do",
        `denver-hide-seek-test-${className}`,
    );
    const open = (file) => new DatabaseSync(join(dir, file), { timeout: 5000 });
    const alarms = open("metadata.sqlite");
    try {
        const { actor_id } = alarms
            .prepare("SELECT actor_id FROM _cf_ALARM WHERE actor_name = ?")
            .get(name);
        const database = open(`${actor_id}.sqlite`);
        const setAlarm = (ms) => {
            const at = BigInt(ms) * 1_000_000n;
            alarms
                .prepare(
                    "UPDATE _cf_ALARM SET scheduled_time = ? WHERE actor_id = ?",
                )
                .run(at, actor_id);
            database
                .prepare("UPDATE _cf_METADATA SET value = ? WHERE key = 1")
                .run(at);
        };
        try {
            return run(database, setAlarm);
        } finally {
            database.close();
        }
    } finally {
        alarms.close();
    }
}
const editDirectory = (run) => editStorage("GameDirectory", "games", run);
const editGame = (game, run) => editStorage("Game", game.gameId, run);

const sender =
    (call) =>
    ({ gameId, tokens }, team, body) =>
        gameRoutes(call, gameId).send(tokens[team], { command: body });

async function openCardGames(call) {
    const games = {
        cards: newGame(),
        early: newGame(),
        late: newGame(),
        reminder: newGame(),
    };
    const act = sender(call);
    for (const game of Object.values(games)) {
        const created = await call("POST", "/api/games", { body: game });
        assert.equal(created.status, 201, created.text);
        const { view } = snapshotOf(await act(game, "a", command("start", 0)));
        snapshotOf(
            await act(
                game,
                "a",
                command("lock", view.revision, { stationId: eligible[0] }),
            ),
        );
    }
    return games;
}

async function cardSnapshot(call, game, team, query = "") {
    const { at } = gameRoutes(call, game.gameId);
    const result = await call("GET", at(query), { token: game.tokens[team] });
    if (team === "b") {
        assertNoStation(result, eligible[0]);
        assertNoStation(result, eligible[1]);
        assert.ok(!mentions(result.json, "leftStationId"));
        assert.ok(!mentions(result.json, "moveReminderSent"));
    }
    return snapshotOf(result);
}

async function playCards(call, { cards, early, late, reminder }) {
    const act = sender(call);
    await check(
        "photo exceptions must fit the question and cannot carry an attachment",
        async () => {
            const { view } = await cardSnapshot(call, cards, "b");
            const asked = snapshotOf(
                await act(
                    cards,
                    "b",
                    command("ask", view.revision, {
                        question: {
                            kind: "manual",
                            catalogId: "photo-tree",
                            text: "A tree in your zone",
                            requestPhoto: true,
                        },
                    }),
                ),
            ).view;
            const answer = { type: "unable", photoUnavailable: true };
            const reply = command("answer", asked.revision, {
                questionSeq: 1,
                answer,
            });
            const { send } = gameRoutes(call, cards.gameId);
            assertError(
                await send(cards.tokens.a, {
                    command: reply,
                    photo: JPEGS.baseline,
                }),
                400,
            );
            const done = snapshotOf(await act(cards, "a", reply)).view;
            assert.deepEqual(done.exchanges[0].reply.answer, answer);
            const pending = snapshotOf(
                await act(
                    cards,
                    "b",
                    command("ask", done.revision, {
                        question: {
                            kind: "radius",
                            catalogId: "radar-1",
                            center: { lat: 39.75, lng: -105 },
                            miles: 1,
                        },
                    }),
                ),
            ).view;
            assertError(
                await act(
                    cards,
                    "a",
                    command("answer", pending.revision, {
                        questionSeq: 2,
                        answer,
                    }),
                ),
                409,
            );
        },
    );
    await check(
        "only hiders can shrink a zone, retries apply once and Move resets the radius",
        async () => {
            const { view } = await cardSnapshot(call, early, "a");
            const size = { radiusMiles: 0.125 };
            const seeker = await cardSnapshot(call, early, "b");
            assertError(
                await act(
                    early,
                    "b",
                    command("resize-zone", seeker.view.revision, size),
                ),
                409,
            );
            const shrink = command("resize-zone", view.revision, size);
            const smaller = snapshotOf(await act(early, "a", shrink));
            sameView(smaller, snapshotOf(await act(early, "a", shrink)));
            assert.equal(
                (await cardSnapshot(call, early, "b")).view.zoneSizes[0]
                    .radiusMiles,
                0.125,
            );
            const move = command("move", smaller.view.revision, { minutes: 1 });
            const moved = snapshotOf(await act(early, "a", move));
            sameView(moved, snapshotOf(await act(early, "a", move)));
            assert.equal(moved.view.zoneSizes, undefined);
            assert.equal(moved.view.moves.length, 1);
            assert.equal(moved.view.leftStationId, eligible[0]);
        },
    );
    await check(
        "an early Move lock changes no seeker fields and cannot resume play early",
        async () => {
            const before = await cardSnapshot(call, early, "b");
            const { revision } = before.view;
            assertError(
                await act(
                    early,
                    "a",
                    command("lock", revision, { stationId: eligible[0] }),
                ),
                409,
            );
            const lock = command("lock", revision, { stationId: eligible[1] });
            const locked = snapshotOf(await act(early, "a", lock));
            assert.equal(locked.view.lock.stationId, eligible[1]);
            assert.equal(locked.view.moves[0].endedAt, undefined);
            sameView(before, await cardSnapshot(call, early, "b"));
            assertError(
                await act(early, "b", command("finish", revision)),
                409,
            );
            assertError(
                await act(early, "a", command("pause", locked.view.revision)),
                409,
            );
            for (const game of [late, reminder]) {
                const { view } = await cardSnapshot(call, game, "a");
                snapshotOf(
                    await act(
                        game,
                        "a",
                        command("move", view.revision, { minutes: 1 }),
                    ),
                );
            }
        },
    );
}

// Rewind only the stopped Worker's fixtures so the next process sees missed deadlines.
function ageCardGames(games) {
    for (const game of Object.values(games)) {
        editGame(game, (database, setAlarm) => {
            const row = database.prepare("SELECT state FROM game").get();
            const timestamps = new Set([
                "startedAt",
                "deadline",
                "seekingStartedAt",
                "lockedAt",
                "askedAt",
                "answeredAt",
            ]);
            const state = JSON.parse(row.state, (key, value) =>
                timestamps.has(key) ? value - 6 * 60_000 : value,
            );
            database
                .prepare("UPDATE game SET state = ?")
                .run(JSON.stringify(state));
            // Leave one alarm in the future so only a poll can send the reminder.
            if (game === games.reminder) setAlarm(Date.now() + 10 * 60_000);
            else if (state.round.moves) setAlarm(Date.now() - 1000);
        });
    }
}

async function reopenCardGames(call, { cards, early, late }) {
    const act = sender(call);
    await check(
        "an expired Veto, Gilded Inquiry or Randomize leaves the question open for a late answer",
        async () => {
            const before = await cardSnapshot(call, cards, "a");
            const reply = (answer) =>
                act(
                    cards,
                    "a",
                    command("answer", before.view.revision, {
                        questionSeq: 2,
                        answer,
                    }),
                );
            for (const type of ["veto", "remove", "randomize"]) {
                const result = await reply({ type });
                assertError(result, 409);
                assert.match(result.json.error, /card window has closed/i);
            }
            sameView(before, await cardSnapshot(call, cards, "a"));
            const after = snapshotOf(
                await reply({ type: "code", code: "inside" }),
            ).view;
            assert.equal(after.exchanges[1].reply.answer.code, "inside");
        },
    );
    await check(
        "after restart an early lock resumes at the exact deadline and a late one waits for arrival",
        async () => {
            const { view } = await cardSnapshot(call, early, "b");
            assert.equal(view.moves[0].endedAt, view.moves[0].deadline);
            const caught = snapshotOf(
                await act(early, "b", command("finish", view.revision)),
            ).view;
            assert.equal(caught.moves[0].endedAt, view.moves[0].deadline);
            const waiting = await cardSnapshot(call, late, "b");
            const { revision, moves } = waiting.view;
            assert.equal(moves[0].endedAt, undefined);
            assertError(await act(late, "b", command("finish", revision)), 409);
            const locked = snapshotOf(
                await act(
                    late,
                    "a",
                    command("lock", revision, { stationId: eligible[1] }),
                ),
            ).view;
            assert.ok(locked.moves[0].endedAt > moves[0].deadline);
            assert.equal(locked.moves[0].endedAt, locked.lock.lockedAt);
            const updated = await cardSnapshot(
                call,
                late,
                "b",
                `?since=${revision}&phase=seeking`,
            );
            assert.deepEqual(updated.view.moves, locked.moves);
        },
    );
}

async function openDirectory(call) {
    const visible = newGame({ publicName: "  Capitol & Friends " });

    await check("the public list is empty and read only at first", async () => {
        const empty = await call("GET", "/api/directory");
        assert.equal(empty.status, 200, empty.text);
        assert.equal(empty.headers.get("cache-control"), "no-store");
        assert.deepEqual(empty.json, { games: [], next: null });
        const cursor = "a".repeat(64);
        for (const query of [
            "?after=",
            `?after=${cursor.toUpperCase()}`,
            `?after=${cursor}0`,
            `?after=${randomUUID()}`,
            `?after=${cursor}&after=${cursor}`,
            `?after=${cursor}&limit=500`,
            "?name=x",
        ]) {
            assertError(await call("GET", `/api/directory${query}`), 400);
        }
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const response = await call(method, "/api/directory", { body: {} });
            assertError(response, 405);
        }
    });

    await check("a named game is listed once it exists", async () => {
        const body = visible;
        const made = await call("POST", "/api/games", { body });
        assert.equal(made.status, 201, made.text);
        assert.deepEqual(made.json, { gameId: visible.gameId });
        await expectListed(call, [[visible, "waiting"]]);
    });

    return visible;
}

function refuseListing(game) {
    editDirectory((database) =>
        database.exec(
            `CREATE TRIGGER refuse BEFORE INSERT ON listings
             WHEN NEW.listing_id = '${listingIdOf(game)}'
             BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`,
        ),
    );
}

async function playListedGames(call, visible, refused) {
    const late = newGame({ publicName: "Late update" });
    const expiring = newGame({ publicName: "Lakewood" });
    const unnamed = newGame();
    const story = { visible, refused, late, expiring, unnamed };
    const act = sender(call);

    await check(
        "several games open at once and only named ones are listed",
        async () => {
            const games = [late, expiring, unnamed, refused];
            const responses = await Promise.all(
                games.map((body) => call("POST", "/api/games", { body })),
            );
            for (const response of responses) {
                assert.equal(response.status, 201, response.text);
            }
            await expectListed(call, [
                [late, "waiting"],
                [expiring, "waiting"],
            ]);
            const page = await call("GET", "/api/directory");
            for (const { gameId, tokens } of [visible, ...games]) {
                for (const secret of [gameId, tokens.a, tokens.b]) {
                    assert.ok(!page.text.includes(secret));
                }
            }
            for (const body of [visible, refused]) {
                const retry = await call("POST", "/api/games", { body });
                assert.equal(retry.status, 200, retry.text);
            }
            for (const publicName of ["Renamed", undefined]) {
                const body = { ...visible, publicName };
                assertError(await call("POST", "/api/games", { body }), 409);
            }
            const fresh = newGame();
            for (const publicName of ["", "Join at evil.com", fresh.gameId]) {
                const body = { ...fresh, publicName };
                assertError(await call("POST", "/api/games", { body }), 400);
            }
        },
    );

    await check("both teams see the name only if there is one", async () => {
        for (const team of ["a", "b"]) {
            const view = async ({ gameId, tokens }) =>
                snapshotOf(
                    await call("GET", `/api/games/${gameId}`, {
                        token: tokens[team],
                    }),
                ).view;
            const named = await view(visible);
            assert.equal(named.publicName, "Capitol & Friends");
            assert.ok(!("publicName" in (await view(unnamed))));
        }
    });

    await check("the list shows a start and never waits for it", async () => {
        for (const game of [visible, refused]) {
            const { view } = snapshotOf(
                await act(game, "a", command("start", 0)),
            );
            const stationId = eligible[0];
            const lock = command("lock", view.revision, { stationId });
            assert.equal((await act(game, "a", lock)).status, 200);
        }
        await expectListed(call, [[visible, "playing"]]);
    });

    return story;
}

async function finishListedGames(call, story) {
    const { visible } = story;
    const act = sender(call);

    await check(
        "a finished game stays between rounds after a swap",
        async () => {
            const seeker = { token: visible.tokens.b };
            const path = `/api/games/${visible.gameId}`;
            const { view } = snapshotOf(await call("GET", path, seeker));
            assert.equal(view.phase, "seeking");
            await expectListed(call, [[visible, "playing"]]);
            const finish = command("finish", view.revision);
            const finished = snapshotOf(await act(visible, "b", finish)).view;
            await expectListed(call, [[visible, "between"]]);
            const swap = command("swap", finished.revision);
            const swapped = snapshotOf(await act(visible, "a", swap)).view;
            assert.equal(swapped.phase, "lobby");
            await sleep(300);
            await expectListed(call, [[visible, "between"]]);
            story.revision = swapped.revision;
        },
    );
}

function rewriteListings(story) {
    const { visible, refused, late, expiring } = story;
    for (const game of [visible, late, expiring]) {
        const { expires_at } = editGame(game, (database) =>
            database.prepare("SELECT expires_at FROM game").get(),
        );
        const row = editDirectory((database) =>
            database
                .prepare("SELECT expires_at FROM listings WHERE listing_id = ?")
                .get(listingIdOf(game)),
        );
        assert.equal(row.expires_at, expires_at, "a status extended a listing");
    }
    for (const game of [visible, refused]) {
        const { noticed_round } = editGame(game, (database) =>
            database.prepare("SELECT noticed_round FROM game").get(),
        );
        assert.equal(noticed_round, 1, "the deadline alarm did not run");
    }

    story.extra = Array.from({ length: 120 }, (_, i) => ({
        gameId: `extra-${i}`,
        publicName: `Extra ${i}`,
    }));
    const past = Date.now() - 1;
    editDirectory((database, setAlarm) => {
        database.exec("DROP TRIGGER refuse");
        const insert = database.prepare(
            "INSERT INTO listings (listing_id, name, status, sequence, expires_at) VALUES (?, ?, 'waiting', 0, ?)",
        );
        for (const game of story.extra) {
            insert.run(listingIdOf(game), game.publicName, past + 86_400_000);
        }
        database
            .prepare("UPDATE listings SET expires_at = ? WHERE listing_id = ?")
            .run(past, listingIdOf(expiring));
        database
            .prepare(
                "UPDATE listings SET status = 'between', sequence = 1000 WHERE listing_id = ?",
            )
            .run(listingIdOf(late));
        setAlarm(past);
    });
    editGame(expiring, (database) =>
        database.prepare("UPDATE game SET expires_at = ?").run(past),
    );
    editGame(refused, (database, setAlarm) => {
        const { attempts } = database
            .prepare("SELECT attempts FROM listing")
            .get();
        assert.equal(attempts, 4, "the alarm did not keep retrying");
        database.exec("UPDATE listing SET retry_at = 0");
        setAlarm(past);
    });
}

async function reopenListedGames(call, story) {
    const { visible, refused, late, expiring, extra, revision } = story;
    const act = sender(call);

    await check(
        "a refused listing arrives later without a visit to its game",
        async () => {
            publicList.delete(expiring);
            const waiting = extra.map((game) => [game, "waiting"]);
            await expectListed(
                call,
                [[late, "between"], [refused, "playing"], ...waiting],
                15_000,
            );
        },
    );

    await check("an expired game cannot return to the list", async () => {
        assertError(await act(expiring, "a", command("start", 0)), 410);
        const retry = await call("POST", "/api/games", { body: expiring });
        assertError(retry, 410);
        await expectListed(call, []);
    });

    await check("a late status never replaces a newer one", async () => {
        const start = await act(late, "a", command("start", 0));
        assert.equal(start.status, 200, start.text);
        const again = await act(visible, "b", command("start", revision));
        assert.equal(again.status, 200, again.text);
        await expectListed(call, [[visible, "playing"]]);
    });
}

async function checkClosedDirectory({ expiring }) {
    await check("the directory erases expired games on its own", async () => {
        const ids = editDirectory((database) =>
            database.prepare("SELECT listing_id AS id FROM listings").all(),
        ).map((row) => row.id);
        assert.equal(ids.length, publicList.size);
        assert.ok(!ids.includes(listingIdOf(expiring)));
    });
}

const SAT = "2027-01-02";
const SUN = "2027-01-03";
const MON = "2027-01-04";
const TUE = "2027-01-05";
const EVERY_STOP = { [SUN]: 5366, [MON]: 6086 };
const EARLIER_FEED = "earlier-feed";
const NEWER_FEED = "newer-feed";
const LAKEWOOD = "34237";
const everyLine = (date) => ({
    ...starterSetup(catalog, "medium", date),
    routeIds: catalog.routes.map((route) => route.id),
    hidingMinutes: 1,
    startStopId: "33727",
});
const day = (date, startMinute = 600, endMinute = 960) => ({
    date,
    startMinute,
    endMinute,
});
const idsOf = (board) => board.stops.map((stop) => stop.id);

function boardOn(template, date) {
    const result = createBoard(catalog, { ...template, date });
    assert.ok(result.ok, `${date} must resolve to a board`);
    return JSON.parse(JSON.stringify(result.board));
}

const startOn = (plan, date) => ({
    dayKey: plan.days.find((planned) => planned.date === date).key,
    expectedPlanVersion: plan.version,
});
const saveDay = (plan, value, replaces) => ({
    day: value,
    ...(replaces && { replaces }),
    expectedPlanVersion: plan.version,
    feedVersion: catalog.feedVersion,
});
const removeDay = (plan, date) => ({ date, expectedPlanVersion: plan.version });

function datedClient(call) {
    const send = sender(call);
    const get = (game, team, rest = "") =>
        call("GET", `/api/games/${game.gameId}${rest}`, {
            token: game.tokens[team],
        });
    return {
        get,
        view: async (game, team) => snapshotOf(await get(game, team)).view,
        board: (game, team, key) => get(game, team, `/board?key=${key}`),
        send,
        act: (game, team, ...fields) => send(game, team, command(...fields)),
    };
}

async function openDatedGames(call) {
    const { get, view, board, act, send } = datedClient(call);
    const template = everyLine(SAT);
    const picks = {
        [SAT]: idsOf(boardOn(template, SAT)).slice(0, 500),
        [SUN]: idsOf(boardOn(template, SUN)).slice(-500),
        [MON]: idsOf(boardOn(template, MON)).slice(0, 500),
    };
    const pickedDay = (date) => ({ ...day(date), stopIds: picks[date] });
    const satOnly = picks[SAT].find((id) => !picks[SUN].includes(id));
    const sunOnly = picks[SUN].find((id) => !picks[SAT].includes(id));
    assert.ok(satOnly && sunOnly, "the two days need different picks");

    const suggestion = { limit: 500, chosenRoutesOnly: false, start: "fixed" };
    const picked = newGame({
        setup: template,
        publicName: "Weekend",
        plan: { days: [pickedDay(SUN), pickedDay(SAT)], suggestion },
    });
    const manual = newGame({
        setup: everyLine(SUN),
        plan: { days: [day(SUN), day(MON, 0, 1440)] },
    });
    const later = newGame({
        setup: everyLine(SUN),
        plan: { days: [day(SUN)] },
    });
    const undated = newGame();
    const story = { picked, later, pickedDay, sunOnly };

    await check(
        "dated games open together and a retry repeats them",
        async () => {
            const games = [picked, manual, later, undated];
            const responses = await Promise.all(
                games.map((body) => call("POST", "/api/games", { body })),
            );
            for (const [i, response] of responses.entries()) {
                assert.equal(response.status, 201, response.text);
                assert.deepEqual(response.json, { gameId: games[i].gameId });
            }
            for (const body of games) {
                const retry = await call("POST", "/api/games", { body });
                assert.equal(retry.status, 200, retry.text);
            }
            for (const plan of [undefined, { days: [day(SUN)] }]) {
                const body = { ...manual, plan };
                assertError(await call("POST", "/api/games", { body }), 409);
            }
            await expectListed(call, [[picked, "waiting"]]);
        },
    );

    await check("both teams see every planned day in date order", async () => {
        for (const team of ["a", "b"]) {
            const { plan, publicName } = await view(manual, team);
            assert.equal(publicName, undefined);
            assert.deepEqual(plan.template, manual.setup);
            const days = [
                { ...day(SUN), key: `0-${SUN}`, count: EVERY_STOP[SUN] },
                {
                    ...day(MON, 0, 1440),
                    key: `0-${MON}`,
                    count: EVERY_STOP[MON],
                },
            ];
            assert.deepEqual(plan.days, days);
            assert.deepEqual(plan.current, days[0]);
            assert.equal(plan.version, 0);

            const suggested = await view(picked, team);
            assert.equal(suggested.publicName, "Weekend");
            assert.deepEqual(
                suggested.plan.days.map(({ date, count }) => [date, count]),
                [
                    [SAT, 500],
                    [SUN, 500],
                ],
            );
            assert.ok(!("plan" in (await view(undated, team))));
        }
    });

    await check("each day has its own board behind the invites", async () => {
        const { days } = (await view(manual, "a")).plan;
        for (const { key, date } of days) {
            const expected = boardOn(manual.setup, date);
            for (const team of ["a", "b"]) {
                const response = await board(manual, team, key);
                assert.equal(response.status, 200, response.text);
                assert.equal(response.headers.get("cache-control"), "no-store");
                assert.deepEqual(parseBoard(response.json), expected);
            }
        }
        const current = await get(manual, "b", "/board");
        assert.deepEqual(current.json, boardOn(manual.setup, SUN));
        const saturday = await board(picked, "b", `0-${SAT}`);
        assert.deepEqual(new Set(idsOf(saturday.json)), new Set(picks[SAT]));

        const sunday = `/api/games/${manual.gameId}/board?key=0-${SUN}`;
        assertError(await call("GET", sunday), 401);
        const { a: stranger } = picked.tokens;
        assertError(await call("GET", sunday, { token: stranger }), 403);
        assertError(await board(manual, "a", `1-${SUN}`), 409);
        assertError(await board(manual, "a", `0-${SAT}`), 409);
        assertError(await board(undated, "a", `0-${SAT}`), 409);
        for (const key of ["", SUN, `0-${SUN}&key=0-${SUN}`, `0-${SUN}&x=1`]) {
            assertError(await board(manual, "a", key), 400);
        }
    });

    await check("create refuses a plan that cannot be played", async () => {
        const fresh = newGame({ setup: manual.setup, plan: manual.plan });
        const unknown = { ...day(SUN), stopIds: ["no-such-stop"] };
        for (const [status, change] of [
            [400, { plan: { days: [day(MON)] } }],
            [400, { plan: { days: [day(SUN), day("2027-06-01")] } }],
            [400, { plan: { days: [day(SUN), day(SUN, 0, 60)] } }],
            [400, { plan: { days: [day(SUN)], suggestion } }],
            [400, { plan: { days: [unknown], suggestion } }],
            [409, { setup: { ...fresh.setup, feedVersion: "old-feed" } }],
        ]) {
            const body = { ...fresh, ...change };
            assertError(await call("POST", "/api/games", { body }), status);
        }
        assertError(await get(fresh, "a"), 404);
    });

    await check(
        "both teams can open a spaced list without a start",
        async () => {
            const game = (start) =>
                newGame({
                    setup: { ...template, startStopId: undefined },
                    plan: {
                        days: [pickedDay(SAT)],
                        suggestion: { ...suggestion, start },
                    },
                });
            for (const start of ["fixed", "nearest"]) {
                const response = await call("POST", "/api/games", {
                    body: game(start),
                });
                assertError(response, 400);
            }
            const body = game("spaced");
            const created = await call("POST", "/api/games", { body });
            assert.equal(created.status, 201, created.text);
            for (const team of ["a", "b"]) {
                const { plan } = await view(body, team);
                assert.equal(plan.suggestion.start, "spaced");
                const saved = await board(body, team, plan.days[0].key);
                assert.equal(saved.status, 200, saved.text);
                assert.deepEqual(
                    new Set(idsOf(saved.json)),
                    new Set(picks[SAT]),
                );
            }
        },
    );

    await check(
        "only one of several simultaneous date edits wins",
        async () => {
            const before = await view(manual, "a");
            const { plan } = before;
            const edits = [0, 1, 2, 3].map((i) =>
                command("save-day", 0, saveDay(plan, day(SUN, 610 + i), SUN)),
            );
            const team = (i) => (i % 2 ? "b" : "a");
            const responses = await Promise.all(
                edits.map((edit, i) => send(manual, team(i), edit)),
            );
            const won = snapshotOf(winners(responses)).view;
            const winner = responses.findIndex((r) => r.status === 200);
            const sunday = { ...day(SUN, 610 + winner), key: `1-${SUN}` };
            assert.deepEqual(won.plan, {
                ...plan,
                version: 1,
                days: [{ ...plan.days[0], ...sunday }, plan.days[1]],
                current: { ...plan.current, ...sunday },
            });
            assert.equal(won.revision, before.revision);

            const repeat = await send(manual, team(winner), edits[winner]);
            assert.deepEqual(snapshotOf(repeat).view.plan, won.plan);
            const reused = { ...edits[winner], day: day(TUE) };
            assertError(await send(manual, team(winner), reused), 409);

            assertError(await board(manual, "a", `0-${SUN}`), 409);
            assert.equal((await board(manual, "a", `0-${MON}`)).status, 200);
            const current = startOn(won.plan, SUN);
            for (const fields of [
                startOn(plan, SUN),
                startOn(plan, MON),
                { ...startOn(plan, SUN), expectedPlanVersion: 1 },
                { ...current, expectedPlanVersion: undefined },
                { ...current, dayKey: undefined },
            ]) {
                assertError(await act(manual, "a", "start", 0, fields), 409);
            }
            assert.equal((await view(manual, "a")).phase, "lobby");
        },
    );

    await check("a poll notices a date edit on its own", async () => {
        const { plan, revision } = await view(manual, "b");
        const query = `?since=${revision}&phase=lobby`;
        const same = await get(manual, "b", `${query}&plan=${plan.version}`);
        assert.equal(api.pollSchema.parse(same.json).unchanged, true);
        const changed = snapshotOf(await get(manual, "b", `${query}&plan=0`));
        assert.deepEqual(changed.view.plan, plan);
        assert.equal(changed.view.revision, revision);
        const older = await get(manual, "b", query);
        assert.equal(older.json.unchanged, true);
        for (const bad of [
            `${query}&plan=`,
            `${query}&plan=01`,
            `${query}&plan=0&plan=0`,
            `${query}&key=0`,
            "?plan=0",
            `?since=${revision}&plan=0`,
        ]) {
            assertError(await get(manual, "b", bad), 400);
        }
    });

    await check("a later day uses every line the host chose", async () => {
        const { plan } = await view(later, "a");
        const add = command("save-day", 0, saveDay(plan, day(MON)));
        const added = await send(later, "a", add);
        const monday = snapshotOf(added).view.plan.days[1];
        assert.equal(monday.count, EVERY_STOP[MON]);
        const response = await board(later, "b", monday.key);
        assert.deepEqual(response.json, boardOn(later.setup, MON));
        story.add = add;
    });

    await check("a date edit must fit its date and the schedule", async () => {
        const { plan } = await view(picked, "a");
        const monday = saveDay(plan, pickedDay(MON));
        const bytes = JSON.stringify(command("save-day", 0, monday)).length;
        assert.ok(bytes > 4000 && bytes < MAX_COMMAND_BYTES);
        const stopIds = picks[SUN];
        for (const [status, change] of [
            [400, { day: day(MON) }],
            [400, { day: { ...day(MON), stopIds } }],
            [400, { day: { ...monday.day, date: "2027-06-01" } }],
            [409, { feedVersion: "old-feed" }],
            [409, { expectedPlanVersion: 1 }],
            [409, { day: pickedDay(SUN) }],
            [409, { replaces: TUE }],
        ]) {
            const fields = { ...monday, ...change };
            const response = await act(picked, "b", "save-day", 0, fields);
            assertError(response, status);
        }
        assert.deepEqual((await view(picked, "b")).plan, plan);
        const missing = removeDay(plan, MON);
        for (const [game, fields] of [
            [picked, missing],
            [undated, missing],
        ]) {
            assertError(await act(game, "b", "remove-day", 0, fields), 409);
        }
        assertError(await act(undated, "a", "save-day", 0, monday), 409);
        assertError(
            await act(undated, "a", "start", 0, startOn(plan, SAT)),
            409,
        );
    });

    await check(
        "a started day keeps its board when it is removed",
        async () => {
            const { plan } = await view(picked, "a");
            const sunday = plan.days[1];
            const start = command("start", 0, startOn(plan, SUN));
            assertError(await send(picked, "b", start), 409);
            const started = snapshotOf(await send(picked, "a", start)).view;
            assert.deepEqual(started.plan.current, sunday);
            await expectListed(call, [[picked, "playing"]]);
            const pinned = await board(picked, "a", sunday.key);
            assert.deepEqual(new Set(idsOf(pinned.json)), new Set(picks[SUN]));

            const { revision, deadline } = started;
            const remove = command(
                "remove-day",
                revision,
                removeDay(started.plan, SUN),
            );
            const removed = snapshotOf(await send(picked, "b", remove)).view;
            assert.deepEqual(removed.plan.days, [plan.days[0]]);
            assert.deepEqual(removed.plan.current, sunday);
            assert.equal(removed.revision, revision);
            assert.equal(removed.deadline, deadline);
            for (const path of ["/board", `/board?key=${sunday.key}`]) {
                assert.equal((await get(picked, "b", path)).text, pinned.text);
            }
            const retried = snapshotOf(await send(picked, "a", start)).view;
            assert.equal(retried.deadline, deadline);
            Object.assign(story, { sunday, remove });

            const lock = (stationId) =>
                act(picked, "a", "lock", revision, { stationId });
            assertError(await lock(satOnly), 409);
            const before = await view(picked, "b");
            const locked = snapshotOf(await lock(sunOnly)).view;
            assert.equal(locked.lock.stationId, sunOnly);
            const hidden = await get(picked, "b");
            assertNoStation(hidden, sunOnly);
            sameView(snapshotOf(hidden), { ...hidden.json, view: before });

            const monday = saveDay(locked.plan, pickedDay(MON));
            const added = snapshotOf(
                await act(picked, "a", "save-day", locked.revision, monday),
            ).view;
            assert.equal(added.revision, locked.revision);
            assert.deepEqual(added.plan.current, sunday);
            const poll = await get(
                picked,
                "b",
                `?since=${before.revision}&phase=hiding&plan=${before.plan.version}`,
            );
            const replay = await send(picked, "b", remove);
            for (const response of [poll, replay]) {
                assertNoStation(response, sunOnly);
                const seen = snapshotOf(response).view;
                assert.equal(seen.revision, before.revision);
                assert.deepEqual(seen.plan, added.plan);
            }
        },
    );

    return story;
}

async function finishDatedGames(call, story) {
    const { picked, sunday, sunOnly } = story;
    const { get, view, board, act } = datedClient(call);

    await check("a swap releases the day the last round used", async () => {
        const seeking = await view(picked, "b");
        assert.equal(seeking.phase, "seeking");
        const { revision, plan } = snapshotOf(
            await act(picked, "b", "finish", seeking.revision),
        ).view;
        assert.deepEqual(plan.current, sunday);
        assert.equal((await board(picked, "a", sunday.key)).status, 200);

        const response = await act(picked, "a", "swap", revision);
        assertNoStation(response, sunOnly);
        const swapped = snapshotOf(response).view;
        assert.equal(swapped.role, "seeker");
        assert.deepEqual(
            swapped.plan.days.map((planned) => planned.date),
            [SAT, MON],
        );
        assert.deepEqual(swapped.plan.current, swapped.plan.days[0]);
        assertError(await board(picked, "a", sunday.key), 409);
        const current = await get(picked, "b", "/board");
        assert.equal(current.json.setup.date, SAT);
        await expectListed(call, [[picked, "between"]]);
        story.swapped = swapped;
    });
}

function ageSchedule({ later }) {
    editGame(later, (database) => {
        for (const [table, column] of [
            ["game", "state"],
            ["receipts", "signature"],
            ["day_boards", "json"],
        ]) {
            database
                .prepare(
                    `UPDATE ${table} SET ${column} = replace(${column}, ?, ?)`,
                )
                .run(catalog.feedVersion, EARLIER_FEED);
        }
    });
}

async function reopenDatedGames(call, story) {
    const { picked, later, pickedDay, add, remove, swapped } = story;
    const { view, board, act, send } = datedClient(call);

    await check(
        "planned days, boards and edits survive a restart",
        async () => {
            const reopened = await view(picked, "a");
            sameView({ view: reopened }, { view: swapped });
            for (const { key, date, count } of reopened.plan.days) {
                const response = await board(picked, "a", key);
                assert.equal(response.json.setup.date, date);
                assert.equal(response.json.stops.length, count);
            }
            const replay = snapshotOf(await send(picked, "b", remove)).view;
            assert.deepEqual(replay.plan, swapped.plan);
            const monday = startOn(swapped.plan, MON);
            const started = await act(
                picked,
                "b",
                "start",
                swapped.revision,
                monday,
            );
            assert.equal(snapshotOf(started).view.role, "hider");
            const stationId = pickedDay(MON).stopIds.at(-1);
            const { revision } = started.json.view;
            const locked = await act(picked, "b", "lock", revision, {
                stationId,
            });
            assert.equal(locked.json.view.lock.stationId, stationId);
            await expectListed(call, [[picked, "playing"]]);
        },
    );

    await check(
        "a newer schedule changes only the days saved on it",
        async () => {
            const { plan } = await view(later, "a");
            assert.equal(plan.template.feedVersion, EARLIER_FEED);
            const read = () =>
                Promise.all(plan.days.map(({ key }) => board(later, "a", key)));
            const boards = await read();
            const fields = saveDay(plan, day(TUE));
            const sent = { ...add, feedVersion: EARLIER_FEED };
            const replay = snapshotOf(await send(later, "a", sent)).view;
            assert.deepEqual(replay.plan, plan);
            const stale = { ...fields, feedVersion: EARLIER_FEED };
            assertError(await act(later, "a", "save-day", 0, stale), 409);
            const saved = snapshotOf(
                await act(later, "a", "save-day", 0, fields),
            ).view.plan;
            assert.deepEqual(saved.days.slice(0, 2), plan.days);
            const added = await board(later, "b", saved.days[2].key);
            assert.equal(added.json.feedVersion, catalog.feedVersion);
            for (const [i, response] of (await read()).entries()) {
                assert.equal(response.text, boards[i].text);
                assert.equal(response.json.feedVersion, EARLIER_FEED);
            }
            const start = (date) =>
                act(later, "a", "start", 0, startOn(saved, date));
            assertNeedsReview(await start(SUN));
            const started = snapshotOf(await start(TUE)).view;
            assert.deepEqual(started.plan.current, saved.days[2]);
        },
    );
}

const SCHEDULE_CONTROL = "/api/test-schedule";
const SCHEDULE_WORKER = `
import worker, { Game, GameDirectory } from "./worker/index";

let schedule = {};
let reads = 0;

class TestGame extends Game {
    constructor(ctx, env) {
        const fetch = async (...args) => {
            const { delay, status, text } = schedule;
            reads++;
            await new Promise((resolve) => setTimeout(resolve, delay));
            return text === undefined
                ? env.ASSETS.fetch(...args)
                : new Response(text, { status });
        };
        super(ctx, { ...env, ASSETS: { fetch } });
    }
}

export { GameDirectory, TestGame as Game };
export default {
    async fetch(request, env, ctx) {
        if (new URL(request.url).pathname !== "${SCHEDULE_CONTROL}") {
            return worker.fetch(request, env, ctx);
        }
        if (request.method === "PUT") schedule = await request.json();
        return Response.json({ reads });
    },
};
`;

async function startScheduleWorker() {
    const project = join(scratch, "schedule");
    mkdirSync(join(project, "scripts"), { recursive: true });
    for (const name of ["dist-live", "node_modules", "src", "worker"]) {
        symlinkSync(join(ROOT, name), join(project, name));
    }
    const config = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
    const main = config.replace("worker/index.ts", "schedule.mjs");
    assert.notEqual(main, config);
    writeFileSync(join(project, "wrangler.jsonc"), main);
    writeFileSync(join(project, "schedule.mjs"), SCHEDULE_WORKER);
    const launcher = join(project, "scripts/live-test-server.mjs");
    copyFileSync(join(ROOT, "scripts/live-test-server.mjs"), launcher);
    const { startWorker: start } = await import(pathToFileURL(launcher).href);
    return start(project);
}

function scheduleClient(call) {
    const control = async (method, body) => {
        const response = await call(method, SCHEDULE_CONTROL, { body });
        assert.equal(response.status, 200, response.text);
        return response.json.reads;
    };
    const serve = (schedule) => control("PUT", schedule);
    return {
        serve,
        async holdForSchedule(send) {
            const before = await serve({ delay: 1000 });
            let settled = false;
            const response = send().finally(() => (settled = true));
            while (!settled && (await control("GET")) === before) {
                await sleep(10);
            }
            await serve({});
            return { response };
        },
        async open(plan, template = { ...setup, date: plan.days[0].date }) {
            const game = newGame({ setup: template, plan });
            const made = await call("POST", "/api/games", { body: game });
            assert.equal(made.status, 201, made.text);
            const { view } = datedClient(call);
            return { game, plan: (await view(game, "a")).plan };
        },
    };
}

async function raceDateEdits(call) {
    const { view, board, act, send } = datedClient(call);
    const { serve, holdForSchedule, open } = scheduleClient(call);
    const oneDay = { days: [day(setup.date)] };

    await check("a start survives an edit that began first", async () => {
        const { game, plan } = await open(oneDay);
        const edit = await holdForSchedule(() =>
            act(game, "b", "save-day", 0, saveDay(plan, day(SUN))),
        );
        const fields = startOn(plan, setup.date);
        const start = await act(game, "a", "start", 0, fields);
        assert.equal(snapshotOf(start).view.phase, "hiding");
        assertError(await edit.response, 409);
        const after = await view(game, "a");
        assert.equal(after.phase, "hiding");
        assert.deepEqual(after.plan, plan);
    });

    await check("overlapping date edits apply once", async () => {
        const { game, plan } = await open(oneDay);
        const add = command("save-day", 0, saveDay(plan, day(SUN)));
        const other = command("save-day", 0, saveDay(plan, day(MON)));
        await serve({ delay: 150 });
        const [first, repeat, rival] = await Promise.all([
            send(game, "a", add),
            send(game, "a", add),
            send(game, "b", other),
        ]);
        assert.equal(first.status, repeat.status);
        winners([first, rival]);
        const { plan: saved } = await view(game, "b");
        const date = first.status === 200 ? SUN : MON;
        assert.equal(saved.version, 1);
        assert.deepEqual(
            saved.days.map((planned) => planned.date),
            [setup.date, date],
        );

        const late = await holdForSchedule(() =>
            act(game, "a", "save-day", 0, saveDay(saved, day(TUE))),
        );
        const fields = removeDay(saved, date);
        const removed = await act(game, "b", "remove-day", 0, fields);
        assert.deepEqual(snapshotOf(removed).view.plan.days, plan.days);
        assertError(await late.response, 409);
        assertError(await board(game, "a", `2-${TUE}`), 409);
    });
}

async function raceStarts(call) {
    const { view, act, send } = datedClient(call);
    const { serve, holdForSchedule, open } = scheduleClient(call);

    await check("a start loses to an edit saved before it", async () => {
        const { game, plan } = await open({ days: [day(SAT), day(SUN)] });
        const start = await holdForSchedule(() =>
            act(game, "a", "start", 0, startOn(plan, SUN)),
        );
        const fields = saveDay(plan, day(SUN, 700), SUN);
        const edit = await act(game, "b", "save-day", 0, fields);
        const saved = snapshotOf(edit).view.plan;
        const refused = await start.response;
        assertError(refused, 409);
        assert.match(refused.json.error, /^The planned dates changed/);
        const after = await view(game, "a");
        assert.equal(after.phase, "lobby");
        assert.deepEqual(after.plan, saved);
        const again = await act(game, "a", "start", 0, startOn(saved, SUN));
        assert.equal(snapshotOf(again).view.phase, "hiding");
    });

    await check("overlapping starts begin one round", async () => {
        const { game, plan } = await open({ days: [day(SAT), day(SUN)] });
        const start = command("start", 0, startOn(plan, SUN));
        const other = command("start", 0, startOn(plan, SAT));
        await serve({ delay: 150 });
        const [first, repeat, rival] = await Promise.all(
            [start, start, other].map((body) => send(game, "a", body)),
        );
        await serve({});
        assert.equal(first.status, repeat.status);
        const won = snapshotOf(winners([first, rival])).view;
        const { revision, deadline } = await view(game, "a");
        assert.equal(revision, 1);
        assert.equal(deadline, won.deadline);
    });
}

const publish = (change) => JSON.stringify({ ...published, ...change });
const WITHOUT_LAKEWOOD = publish({
    stops: published.stops.filter(([id]) => id !== LAKEWOOD),
});
const WITHOUT_MONDAY = publish({
    services: published.services.map(([id, days, from, to, add, remove]) => [
        id,
        days,
        from,
        to,
        add.filter((date) => date !== MON),
        [...remove, MON],
    ]),
});

function assertNeedsReview(response) {
    assertError(response, 409);
    const { error } = response.json;
    assert.match(error, /Game.*pencil.*Play days.*save/i);
    assert.ok(error.length <= 160, "a phone hides a longer message");
}

async function changeSchedule(call) {
    const { view, board, act, send } = datedClient(call);
    const { serve, open } = scheduleClient(call);
    const template = {
        ...starterSetup(catalog, "small", SAT),
        hidingMinutes: 1,
    };
    const days = [day(SAT), day(SUN)];
    const suggestion = {
        limit: 100,
        chosenRoutesOnly: false,
        start: "varied",
    };
    const stopsOn = (date) => idsOf(boardOn(template, date));
    const otherStops = (date) => stopsOn(date).filter((id) => id !== LAKEWOOD);
    const pick = (stops) =>
        days.map((value) => ({ ...value, stopIds: stops(value.date) }));
    const startDay = (game, plan, date) =>
        act(game, "a", "start", 0, startOn(plan, date));
    const [stationId] = otherStops(SUN);

    const playing = await open({ days }, template);
    const manual = await open({ days }, template);
    const suggested = await open({ days: pick(stopsOn), suggestion }, template);
    const spaced = await open(
        {
            days: pick(stopsOn),
            suggestion: { ...suggestion, start: "spaced" },
        },
        template,
    );
    const unaffected = await open(
        { days: pick(otherStops), suggestion },
        template,
    );

    await check(
        "a round keeps its stops when the schedule changes",
        async () => {
            const { game, plan } = playing;
            const start = command("start", 0, startOn(plan, SUN));
            const started = snapshotOf(await send(game, "a", start)).view;
            for (const text of [WITHOUT_LAKEWOOD, "{"]) {
                await serve({ text });
                const replay = snapshotOf(await send(game, "a", start)).view;
                assert.equal(replay.deadline, started.deadline);
                assert.equal(replay.revision, started.revision);
            }
            const lock = { stationId: LAKEWOOD };
            const locked = await act(game, "a", "lock", started.revision, lock);
            assert.equal(snapshotOf(locked).view.lock.stationId, LAKEWOOD);
        },
    );

    await check(
        "a start needs a review once its day loses a stop",
        async () => {
            await serve({ text: WITHOUT_LAKEWOOD });
            for (const { game, plan } of [manual, suggested, spaced]) {
                assertNeedsReview(await startDay(game, plan, SUN));
                const after = await view(game, "a");
                assert.equal(after.phase, "lobby");
                assert.equal(after.revision, 0);
                assert.deepEqual(after.plan, plan);
            }
        },
    );

    await check("a reviewed day starts without the lost stop", async () => {
        const reviewed = { ...day(SUN), stopIds: otherStops(SUN) };
        for (const [{ game, plan }, value] of [
            [manual, day(SUN)],
            [suggested, reviewed],
            [spaced, reviewed],
        ]) {
            const fields = saveDay(plan, value, SUN);
            const edit = await act(game, "b", "save-day", 0, fields);
            const saved = snapshotOf(edit).view.plan;
            assert.deepEqual(saved.days[0], plan.days[0]);
            assertNeedsReview(await startDay(game, saved, SAT));
            const started = snapshotOf(await startDay(game, saved, SUN)).view;
            assert.deepEqual(started.plan.current, saved.days[1]);
            const lock = (stationId) =>
                act(game, "a", "lock", started.revision, { stationId });
            assertError(await lock(LAKEWOOD), 409);
            const locked = snapshotOf(await lock(stationId)).view;
            assert.equal(locked.lock.stationId, stationId);
        }
    });

    await check("a start ignores a lost stop nobody approved", async () => {
        const { game, plan } = unaffected;
        const { key } = plan.days[1];
        const before = await board(game, "b", key);
        const started = snapshotOf(await startDay(game, plan, SUN)).view;
        assert.deepEqual(started.plan, { ...plan, current: plan.days[1] });
        assert.equal((await board(game, "b", key)).text, before.text);
    });

    await check("a start checks only the chosen day", async () => {
        await serve({});
        const { game, plan } = await open({ days: [day(SUN), day(MON)] });
        await serve({ text: WITHOUT_MONDAY });
        assertNeedsReview(await startDay(game, plan, MON));
        const started = snapshotOf(await startDay(game, plan, SUN)).view;
        assert.equal(started.phase, "hiding");
    });

    await check(
        "a newer schedule needs a review for the same stops",
        async () => {
            await serve({});
            const { game, plan } = await open({ days });
            await serve({ text: publish({ feedVersion: NEWER_FEED }) });
            assertNeedsReview(await startDay(game, plan, SUN));
            const fields = {
                ...saveDay(plan, day(SUN), SUN),
                feedVersion: NEWER_FEED,
            };
            const edit = await act(game, "a", "save-day", 0, fields);
            const saved = snapshotOf(edit).view.plan;
            assert.equal(saved.days[1].count, plan.days[1].count);
            const started = snapshotOf(await startDay(game, saved, SUN)).view;
            assert.equal(started.phase, "hiding");
        },
    );

    await check("a start waits for a schedule it can read", async () => {
        await serve({});
        const { game, plan } = await open({ days });
        const start = command("start", 0, startOn(plan, SUN));
        for (const broken of [{ text: "{" }, { text: "", status: 500 }]) {
            await serve(broken);
            assertError(await send(game, "a", start), 503);
            assert.deepEqual((await view(game, "a")).plan, plan);
        }
        await serve({});
        const started = snapshotOf(await send(game, "a", start)).view;
        assert.equal(started.phase, "hiding");
        const replay = snapshotOf(await send(game, "a", start)).view;
        assert.equal(replay.deadline, started.deadline);
    });

    await check("the next round checks its day again", async () => {
        const { game } = playing;
        const { deadline } = await view(game, "b");
        await sleep(Math.max(0, deadline - Date.now() + 500));
        const { revision } = await view(game, "b");
        const finish = await act(game, "b", "finish", revision);
        const finished = snapshotOf(finish).view;
        const swap = await act(game, "b", "swap", finished.revision);
        const lobby = snapshotOf(swap).view;
        const start = (plan) =>
            act(game, "b", "start", lobby.revision, startOn(plan, SUN));
        await serve({ text: WITHOUT_LAKEWOOD });
        assertNeedsReview(await start(lobby.plan));
        const fields = saveDay(lobby.plan, day(SUN), SUN);
        const edit = await act(game, "a", "save-day", lobby.revision, fields);
        const started = snapshotOf(await start(snapshotOf(edit).view.plan));
        assert.equal(started.view.phase, "hiding");
        assert.equal(started.view.roundNumber, 2);
    });
}

async function checkSchedules() {
    const controlled = await startScheduleWorker();
    try {
        const call = client(controlled.base);
        await raceDateEdits(call);
        await raceStarts(call);
        await changeSchedule(call);
    } finally {
        await controlled.stop();
    }
}

let worker;
let failed = false;
let schedules;
try {
    schedules = checkSchedules();
    schedules.catch(() => {});
    worker = await startWorker(scratch);
    let call = client(worker.base);
    const visible = await openDirectory(call);
    await worker.stop();
    const refused = newGame({ publicName: "Refused at first" });
    refuseListing(refused);
    worker = await startWorker(scratch);
    call = client(worker.base);
    const listed = await playListedGames(call, visible, refused);
    const planned = await openDatedGames(call);
    const cards = await openCardGames(call);
    const context = await firstRun(call);
    await playCards(call, cards);
    await finishListedGames(call, listed);
    await schedules;
    await finishDatedGames(call, planned);
    await worker.stop();
    rewriteListings(listed);
    ageSchedule(planned);
    ageCardGames(cards);
    worker = await startWorker(scratch);
    call = client(worker.base);
    await secondRun(call, context);
    await reopenListedGames(call, listed);
    await reopenDatedGames(call, planned);
    await reopenCardGames(call, cards);
    await check(
        "a poll before a delayed Move alarm saves the reminder privately without ending the move",
        async () => {
            const { view } = await cardSnapshot(call, cards.reminder, "b");
            assert.ok(view.serverNow >= view.moves[0].deadline);
            assert.equal(view.moves[0].endedAt, undefined);
            await worker.stop();
            editGame(cards.reminder, (db) => {
                const { state } = db.prepare("SELECT state FROM game").get();
                const { round, publicRevision } = JSON.parse(state);
                assert.equal(round.moveReminderSent, true);
                assert.equal(round.moves[0].endedAt, undefined);
                assert.equal(publicRevision, view.revision);
            });
        },
    );
    await checkClosedDirectory(listed);
    console.log(`all ${passed} checks passed`);
} catch (error) {
    failed = true;
    console.error(error);
    if (worker) console.error(`wrangler output:\n${worker.log().slice(-4000)}`);
} finally {
    await worker?.stop();
    await schedules?.catch(() => {});
    rmSync(scratch, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
