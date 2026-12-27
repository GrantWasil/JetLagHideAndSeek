import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { createBoard, starterSetup } from "@/live/board";
import { parseCatalog } from "@/live/transit";

import { sendPush } from "./push";

vi.mock("cloudflare:workers", () => ({
    DurableObject: class {
        constructor(ctx, env) {
            this.ctx = ctx;
            this.env = env;
        }
    },
}));
vi.mock("./push", () => ({
    parsePushConfig: async () => ({
        ok: true,
        config: { applicationServerKey: null },
    }),
    sendPush: vi.fn(async () => "sent"),
}));

// Load the Worker under the test runtime, outside the browser project's imports.
const { Game } = await vi.importActual("./game");
const asset = readFileSync("public-live/live/denver-transit.json", "utf8");
const catalog = parseCatalog(JSON.parse(asset));
const setup = {
    ...starterSetup(catalog, "small", catalog.validFrom),
    hidingMinutes: 1,
};
const { board } = createBoard(catalog, setup);
const [first, next] = board.stops;
const minute = 60_000;

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
});

function value(result) {
    expect(result.ok, result.failure).toBe(true);
    return result.value;
}

// Real SQLite statements and Game methods, with local substitutes for the
// Durable Object host and push transport. Reopening keeps only the database.
async function moving() {
    vi.useFakeTimers();
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    const setAlarm = vi.fn(async () => {});
    const storage = {
        setAlarm,
        transactionSync: (run) => run(),
        sql: {
            exec(query, ...params) {
                if (!params.length && query.trimStart().startsWith("CREATE"))
                    return db.exec(query);
                const rows = db.prepare(query).all(...params);
                return { toArray: () => rows };
            },
        },
    };
    const pending = [];
    const open = () =>
        new Game(
            { storage, waitUntil: (task) => pending.push(task) },
            { ASSETS: { fetch: async () => new Response(asset) } },
        );
    const game = open();
    value(
        await game.create({
            fingerprint: "game",
            digests: { a: "a", b: "b" },
            setup,
        }),
    );
    for (const team of ["a", "b"]) {
        value(
            await game.subscribe(team, team, {
                endpoint: "https://example.invalid/" + team,
                keys: { auth: "test", p256dh: "test" },
            }),
        );
    }
    const act = async (worker, revision, fields) => {
        const response = await worker.command("a", {
            command: {
                ...fields,
                id: randomUUID(),
                expectedRevision: revision,
            },
        });
        await Promise.all(pending.splice(0));
        return value(response).view;
    };
    const started = await act(game, 0, { type: "start" });
    const hiding = await act(game, started.revision, {
        type: "lock",
        stationId: first.id,
    });
    vi.setSystemTime(started.deadline);
    await game.alarm();
    sendPush.mockClear();
    const move = await act(game, hiding.revision, { type: "move", minutes: 1 });
    const deadline = move.moves[0].deadline;
    expect(setAlarm).toHaveBeenLastCalledWith(deadline);
    const alerts = () =>
        sendPush.mock.calls.map(([, target, notice]) => [
            target.deviceId,
            notice,
        ]);
    expect(alerts()).toEqual([["b", "move"]]);
    sendPush.mockClear();
    return {
        open,
        deadline,
        alerts,
        poll: (worker) =>
            worker
                .snapshot("b", { since: move.revision, phase: "seeking" })
                .then(value),
        lock: (worker) =>
            act(worker, move.revision, { type: "lock", stationId: next.id }),
        round: () =>
            JSON.parse(db.prepare("SELECT state FROM game").get().state).round,
    };
}

for (const trigger of ["alarm", "poll"]) {
    test(`an early Move lock notifies seekers once when the ${trigger} reaches the deadline`, async () => {
        const { open, deadline, alerts, poll, lock, round } = await moving();
        const worker = open();
        await lock(worker);
        vi.setSystemTime(deadline - 1);
        expect((await poll(worker)).unchanged).toBe(true);
        expect(alerts()).toEqual([]);
        vi.setSystemTime(deadline + minute);
        if (trigger === "alarm") await worker.alarm();
        const { view } = await poll(worker);
        expect(view.moves[0].endedAt).toBe(deadline);
        expect(view).not.toHaveProperty("lock");
        expect(alerts()).toEqual([["b", "move-over"]]);
        expect(round().moves[0].endedAt).toBe(deadline);
        await open().alarm();
        await poll(worker);
        expect(alerts()).toHaveLength(1);
    });

    test(`an overdue Move reminds only hiders once when the ${trigger} reaches the deadline`, async () => {
        const { open, deadline, alerts, poll, lock, round } = await moving();
        const worker = open();
        vi.setSystemTime(deadline);
        if (trigger === "alarm") await worker.alarm();
        expect((await poll(worker)).unchanged).toBe(true);
        expect(alerts()).toEqual([["a", "move-due"]]);
        expect(round().moveReminderSent).toBe(true);
        const restarted = open();
        await restarted.alarm();
        await poll(restarted);
        vi.setSystemTime(deadline + minute);
        const view = await lock(restarted);
        expect(view.moves[0].endedAt).toBe(deadline + minute);
        expect(round()).not.toHaveProperty("moveReminderSent");
        await restarted.alarm();
        expect(alerts()).toEqual([
            ["a", "move-due"],
            ["b", "move-over"],
        ]);
    });
}

test("only authenticated checks advance a Move and concurrent phones cannot duplicate alerts", async () => {
    const { open, deadline, alerts, poll, lock, round } = await moving();
    const worker = open();
    vi.setSystemTime(deadline);
    expect(await worker.snapshot("outsider")).toMatchObject({ ok: false });
    expect(round()).not.toHaveProperty("moveReminderSent");
    expect(alerts()).toEqual([]);
    await Promise.all([poll(worker), worker.snapshot("a"), worker.alarm()]);
    expect(alerts()).toEqual([["a", "move-due"]]);
    await lock(worker);
    expect(alerts()).toEqual([
        ["a", "move-due"],
        ["b", "move-over"],
    ]);
});
