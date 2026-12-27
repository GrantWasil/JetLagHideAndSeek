import { afterEach, describe, expect, test, vi } from "vitest";

import type { Action } from "@/live/api";
import { createClient } from "@/live/client";
import { noticeBetween } from "@/live/play/notices";
import type { Command, TeamId } from "@/live/protocol";
import { GameSession, type SessionState } from "@/live/session";

import {
    board,
    FakeEnvironment,
    FakeServer,
    invites,
    settle,
} from "./live-session-fixtures";

let ids = 0;
const nextId = () =>
    `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;

type Body = Command extends infer C
    ? C extends Command
        ? Omit<C, "id" | "expectedRevision" | "by">
        : never
    : never;

function ready(session: GameSession) {
    const state = session.getState();
    if (state.stage !== "ready") throw new Error(`not ready: ${state.stage}`);
    return state;
}

function action(session: GameSession, body: Body, revision?: number): Action {
    const command = {
        ...body,
        id: nextId(),
        expectedRevision: revision ?? ready(session).snapshot.view.revision,
    };
    return { command };
}

async function phone(server: FakeServer, team: TeamId) {
    const env = new FakeEnvironment(server);
    env.time = team === "a" ? 50_000 : 90_000;
    const session = env.session(invites[team]);
    const states: SessionState[] = [];
    session.subscribe(() => states.push(session.getState()));
    session.start();
    await settle();
    return { env, session, states };
}

const LOCK: Body = { type: "lock", stationId: board.stops[0].id };
const ASK: Body = {
    type: "ask",
    question: { kind: "manual", text: "Are you near water?" },
};

async function hidersLocked(server: FakeServer) {
    const a = await phone(server, "a");
    expect(await a.session.send(action(a.session, { type: "start" }))).toEqual({
        kind: "done",
    });
    expect(await a.session.send(action(a.session, LOCK))).toEqual({
        kind: "done",
    });
    return a;
}

describe("joining", () => {
    test("loads the board and the team view, then polls every five seconds", async () => {
        const server = new FakeServer();
        const { env, session } = await phone(server, "a");
        const state = ready(session);
        expect(state.board).toBe(board);
        expect(state.snapshot.view.team).toBe("a");
        expect(state.link).toBe("online");
        expect(env.nextTimer()).toBe(5_000);
        await env.advance(5_000);
        expect(env.api.pending("snapshot").at(-1)?.poll).toEqual({
            since: 0,
            phase: "lobby",
        });
    });

    test.each([403, 404, 410] as const)(
        "a %i ends the session without retrying",
        async (status) => {
            const env = new FakeEnvironment(new FakeServer());
            env.api.failures.snapshot.push({
                kind: "rejected",
                status,
                message: "gone",
            });
            const session = env.session(invites.a);
            session.start();
            await settle();
            expect(session.getState()).toEqual({
                stage: "ended",
                status,
                message: "gone",
            });
            expect(env.nextTimer()).toBeNull();
        },
    );

    test("a transient failure keeps trying with backoff and fetches the board once", async () => {
        const env = new FakeEnvironment(new FakeServer());
        env.api.failures.snapshot.push({ kind: "offline" });
        const session = env.session(invites.b);
        session.start();
        await settle();
        expect(session.getState()).toMatchObject({
            stage: "joining",
            link: "offline",
        });
        expect(env.nextTimer()).toBe(10_000);
        await env.advance(10_000);
        expect(ready(session).link).toBe("online");
        expect(env.api.pending("board")).toHaveLength(1);
    });
});

describe("polling", () => {
    test("an unchanged poll keeps the same view object and emits nothing", async () => {
        const { env, session, states } = await phone(new FakeServer(), "b");
        const before = ready(session).snapshot;
        const emitted = states.length;
        await env.advance(15_000);
        expect(env.api.pending("snapshot")).toHaveLength(4);
        expect(ready(session).snapshot).toBe(before);
        expect(states).toHaveLength(emitted);
    });

    test("polls only while visible and at once when the phone comes back", async () => {
        const { env, session } = await phone(new FakeServer(), "b");
        env.shown = false;
        session.hidden();
        await env.advance(60_000);
        expect(env.api.pending("snapshot")).toHaveLength(1);
        env.shown = true;
        env.api.hold.add("snapshot");
        session.shown();
        expect(ready(session).link).toBe("checking");
        env.api.pending("snapshot").at(-1)?.deliver();
        await settle();
        expect(env.api.pending("snapshot")).toHaveLength(2);
        expect(ready(session).link).toBe("online");
    });

    test("a phase change at the same revision reaches the seekers", async () => {
        const server = new FakeServer();
        await hidersLocked(server);
        const b = await phone(server, "b");
        const before = ready(b.session).snapshot.view;
        expect(before.phase).toBe("hiding");
        server.now += 61_000;
        b.session.refresh();
        await settle();
        const after = ready(b.session).snapshot.view;
        expect(after.revision).toBe(before.revision);
        expect(after.phase).toBe("seeking");
        expect(noticeBetween(before, after)).toEqual({ kind: "seeking" });
    });

    test("polls right after the hiding deadline instead of waiting five seconds", async () => {
        const server = new FakeServer();
        await hidersLocked(server);
        server.now += 58_000;
        const b = await phone(server, "b");
        expect(b.env.nextTimer()).toBe(2_300);
        server.now += 2_300;
        await b.env.advance(2_300);
        expect(ready(b.session).snapshot.view.phase).toBe("seeking");
        expect(b.env.api.pending("snapshot")).toHaveLength(2);
    });

    test("both phones refresh at the Move deadline without exposing a private early lock", async () => {
        const server = new FakeServer();
        const a = await hidersLocked(server);
        server.now += 61_000;
        expect(
            await a.session.send(
                action(a.session, { type: "move", minutes: 1 }),
            ),
        ).toEqual({ kind: "done" });
        const before = server.snapshot("b").view;
        expect(
            await a.session.send(
                action(a.session, {
                    type: "lock",
                    stationId: board.stops[1].id,
                }),
            ),
        ).toEqual({ kind: "done" });
        expect(server.snapshot("b").view).toEqual(before);
        server.now += 58_000;
        const phones = await Promise.all([
            phone(server, "a"),
            phone(server, "b"),
        ]);
        server.now += 2_300;
        for (const { env, session } of phones) {
            expect(env.nextTimer()).toBe(2_300);
            await env.advance(2_300);
            const view = ready(session).snapshot.view;
            expect(view.moves?.[0].endedAt).toBe(server.now - 300);
            if (view.role === "seeker") expect(view).not.toHaveProperty("lock");
        }
    });

    test("an older poll that lands after the player's own action never rolls the view back", async () => {
        const server = new FakeServer();
        const a = await hidersLocked(server);
        server.now += 61_000;
        const b = await phone(server, "b");
        expect(await b.session.send(action(b.session, ASK))).toEqual({
            kind: "done",
        });
        a.session.refresh();
        await settle();
        await a.session.send(
            action(a.session, {
                type: "answer",
                questionSeq: 1,
                answer: { type: "text", text: "Yes" },
            }),
        );
        b.env.api.hold.add("snapshot");
        b.session.refresh();
        const late = b.env.api.pending("snapshot").at(-1);
        server.now += 2_300;
        b.env.time += 2_300;
        const second = action(
            b.session,
            ASK,
            server.snapshot("b").view.revision,
        );
        expect(await b.session.send(second)).toEqual({ kind: "done" });
        const newest = ready(b.session).snapshot;
        expect(newest.view.exchanges).toHaveLength(2);
        late?.deliver();
        await settle();
        expect(ready(b.session).snapshot).toBe(newest);
        expect(b.session.syncedAt()).toBe(server.now);
    });

    test("backs off on repeated errors and recovers to five seconds", async () => {
        const { env, session } = await phone(new FakeServer(), "a");
        env.api.failures.snapshot.push(
            { kind: "network" },
            { kind: "server", status: 500 },
            { kind: "timeout" },
            { kind: "network" },
        );
        const gaps: (number | null)[] = [];
        for (let i = 0; i < 4; i++) {
            gaps.push(env.nextTimer());
            await env.advance(gaps.at(-1) ?? 0);
        }
        gaps.push(env.nextTimer());
        expect(gaps).toEqual([5_000, 10_000, 20_000, 40_000, 60_000]);
        expect(ready(session).link).toBe("unreachable");
        await env.advance(60_000);
        expect(ready(session).link).toBe("online");
        expect(env.nextTimer()).toBe(5_000);
    });

    test("a late failure from an older request does not mark a working link as down", async () => {
        const { env, session } = await phone(new FakeServer(), "a");
        env.api.hold.add("snapshot");
        env.api.failures.snapshot.push({ kind: "network" });
        session.refresh();
        const failing = env.api.pending("snapshot").at(-1);
        expect(await session.send(action(session, { type: "start" }))).toEqual({
            kind: "done",
        });
        failing?.deliver();
        await settle();
        expect(ready(session).link).toBe("online");
    });

    test("the clock follows server time on the monotonic clock", async () => {
        const server = new FakeServer();
        const { env, session } = await phone(server, "a");
        expect(session.serverNow()).toBe(server.now);
        env.time += 2_500;
        expect(session.serverNow()).toBe(server.now + 2_500);
    });
});

describe("commands", () => {
    test("a successful action updates the local view immediately", async () => {
        const { session } = await phone(new FakeServer(), "a");
        expect(await session.send(action(session, { type: "start" }))).toEqual({
            kind: "done",
        });
        expect(ready(session).snapshot.view.phase).toBe("hiding");
    });

    test("when teammates confirm at once, one wins and the other is told why", async () => {
        const server = new FakeServer();
        const first = await phone(server, "a");
        const second = await phone(server, "a");
        const before = ready(second.session).snapshot.view;
        const mine = action(first.session, { type: "start" });
        const theirs = action(second.session, { type: "start" });
        expect(await first.session.send(mine)).toEqual({ kind: "done" });
        expect(await second.session.send(theirs)).toEqual({
            kind: "failed",
            message: "The game changed. Check the latest state and try again.",
        });
        await settle();
        expect(ready(second.session).snapshot.view.phase).toBe("hiding");
        expect(
            noticeBetween(before, ready(second.session).snapshot.view),
        ).toEqual({ kind: "started" });
    });

    test("an unconfirmed send retried with the same id takes effect once", async () => {
        const server = new FakeServer();
        const a = await hidersLocked(server);
        server.now += 61_000;
        const b = await phone(server, "b");
        const before = ready(a.session).snapshot.view;
        const ask = action(b.session, ASK);
        expect(server.command("b", ask).ok).toBe(true);
        b.env.api.failures.command.push({ kind: "timeout" });
        expect(await b.session.send(ask)).toEqual({
            kind: "retry",
            message:
                "We couldn't confirm that it went through. Trying again won't repeat it.",
        });
        expect(await b.session.send(ask)).toEqual({ kind: "done" });
        expect(b.env.api.pending("command").map((call) => call.action)).toEqual(
            [ask, ask],
        );
        expect(ready(b.session).snapshot.view.exchanges).toHaveLength(1);
        expect(server.snapshot("b").view.exchanges).toHaveLength(1);
        a.session.refresh();
        await settle();
        expect(noticeBetween(before, ready(a.session).snapshot.view)).toEqual({
            kind: "asked",
            seq: 1,
        });
    });

    test("offline sends are reported as not sent and can be tried again", async () => {
        const { env, session } = await phone(new FakeServer(), "a");
        env.api.failures.command.push({ kind: "offline" });
        const start = action(session, { type: "start" });
        expect(await session.send(start)).toEqual({
            kind: "retry",
            message: "You're offline. Nothing was sent.",
        });
        expect(ready(session).link).toBe("offline");
        expect(await session.send(start)).toEqual({ kind: "done" });
        expect(ready(session).link).toBe("online");
    });

    test("seekers hear about answers and never receive the hiders' stop", async () => {
        const server = new FakeServer();
        const a = await hidersLocked(server);
        server.now += 61_000;
        const b = await phone(server, "b");
        await b.session.send(action(b.session, ASK));
        const before = ready(b.session).snapshot.view;
        a.session.refresh();
        await settle();
        expect(
            await a.session.send(
                action(a.session, {
                    type: "answer",
                    questionSeq: 1,
                    answer: { type: "text", text: "Yes" },
                }),
            ),
        ).toEqual({ kind: "done" });
        b.session.refresh();
        await settle();
        expect(noticeBetween(before, ready(b.session).snapshot.view)).toEqual({
            kind: "answered",
            seq: 1,
        });
        expect(JSON.stringify(ready(b.session).snapshot)).not.toContain(
            board.stops[0].id,
        );
    });

    test("a fast reply overtaking a delayed send still reaches the seeker", async () => {
        const server = new FakeServer();
        const a = await hidersLocked(server);
        server.now += 61_000;
        const b = await phone(server, "b");
        const before = ready(b.session).snapshot.view;
        const beforeAsk = ready(a.session).snapshot.view;
        b.env.api.hold.add("command");
        const sent = b.session.send(action(b.session, ASK));
        a.session.refresh();
        await settle();
        expect(
            noticeBetween(beforeAsk, ready(a.session).snapshot.view),
        ).toEqual({ kind: "asked", seq: 1 });
        server.now += 3_000;
        b.env.time += 3_000;
        await a.session.send(
            action(a.session, {
                type: "answer",
                questionSeq: 1,
                answer: { type: "text", text: "Yes" },
            }),
        );
        b.session.refresh();
        await settle();
        b.env.api.pending("command")[0].deliver();
        expect(await sent).toEqual({ kind: "done" });
        expect(noticeBetween(before, ready(b.session).snapshot.view)).toEqual({
            kind: "answered",
            seq: 1,
        });
        expect(b.session.syncedAt()).toBe(server.now);
    });

    test("an ended game stops polling and refuses further sends", async () => {
        const { env, session } = await phone(new FakeServer(), "a");
        const start = action(session, { type: "start" });
        env.api.failures.snapshot.push({
            kind: "rejected",
            status: 410,
            message: "This game has expired.",
        });
        await env.advance(5_000);
        expect(session.getState()).toMatchObject({
            stage: "ended",
            status: 410,
        });
        expect(env.nextTimer()).toBeNull();
        expect(await session.send(start)).toEqual({
            kind: "failed",
            message: "This game is no longer open on this phone.",
        });
        expect(env.api.pending("command")).toHaveLength(0);
    });
});

describe("a proxy in front of the game", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const page = (status: number) => () =>
        new Response("<html>Temporary interruption</html>", {
            status,
            headers: { "Content-Type": "text/html" },
        });
    const refusal = (status: number) => () =>
        Response.json({ error: "The game said no." }, { status });

    function online() {
        const server = new FakeServer();
        const env = new FakeEnvironment(server);
        const replies: ((() => Response) | null)[] = [];
        const sent: Action[] = [];
        const paths: string[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init: RequestInit) => {
                const path = url.replace(/^\/api\/games\/[^/?]+/, "");
                paths.push(path);
                const action =
                    init.method === "POST"
                        ? (JSON.parse(String(init.body)) as Action)
                        : null;
                if (action) sent.push(action);
                const reply = replies.shift();
                if (reply) return reply();
                if (path.startsWith("/board")) return Response.json(board);
                if (!action) return Response.json(server.snapshot("a"));
                const result = server.command("a", action);
                if (!result.ok) throw new Error("The game refused");
                return Response.json(result.value);
            }),
        );
        const session = new GameSession(invites.a, {
            api: createClient(),
            monotonic: env.monotonic,
            setTimer: env.setTimer,
            visible: env.visible,
        });
        const until = (stage: SessionState["stage"], link?: string) =>
            vi.waitFor(() => {
                const state = session.getState();
                expect(state.stage).toBe(stage);
                if (state.stage !== "ended" && link) {
                    expect(state.link).toBe(link);
                }
            });
        const poll = () => env.advance(env.nextTimer() ?? 0);
        return { env, session, replies, sent, paths, until, poll };
    }

    test.each([401, 403, 404, 410])(
        "a %i page leaves the game open until the connection returns",
        async (status) => {
            const { session, replies, until, poll } = online();
            replies.push(page(status));
            session.start();
            await until("joining", "unreachable");
            await poll();
            await until("ready", "online");
            replies.push(page(status));
            await poll();
            await until("ready", "unreachable");
            await poll();
            await until("ready", "online");
        },
    );

    test.each([401, 403, 404, 409, 410])(
        "a %i page in place of the board is asked for again later",
        async (status) => {
            const { session, replies, paths, until, poll } = online();
            replies.push(null, page(status));
            session.start();
            await until("joining", "unreachable");
            expect(paths).toHaveLength(2);
            await poll();
            await until("ready", "online");
        },
    );

    test.each([401, 403, 404, 410])(
        "the game's own %i still ends it",
        async (status) => {
            const { env, session, replies, until, poll } = online();
            session.start();
            await until("ready", "online");
            replies.push(refusal(status));
            await poll();
            await until("ended");
            expect(session.getState()).toMatchObject({ status });
            expect(env.nextTimer()).toBeNull();
        },
    );

    test("the game's own 409 for a board gets the latest one at once", async () => {
        const { env, session, replies, paths, until } = online();
        replies.push(null, refusal(409));
        session.start();
        await until("ready", "online");
        expect(paths.filter((p) => p.startsWith("/board"))).toHaveLength(2);
        expect(env.time).toBe(0);
    });

    test.each([403, 404, 409])(
        "a %i page on an action waits for the player to try again",
        async (status) => {
            const { session, replies, sent, until, poll } = online();
            session.start();
            await until("ready", "online");
            const start = action(session, { type: "start" });
            replies.push(page(status));
            expect(await session.send(start)).toEqual({
                kind: "retry",
                message:
                    "We couldn't confirm that it went through. Trying again won't repeat it.",
            });
            await poll();
            await until("ready", "online");
            expect(sent).toEqual([start]);
            expect(await session.send(start)).toEqual({ kind: "done" });
            expect(sent).toEqual([start, start]);
            expect(ready(session).snapshot.view.phase).toBe("hiding");
        },
    );
});
