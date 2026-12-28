import { describe, expect, test } from "vitest";

import type { Action, PollResult, Snapshot } from "@/live/api";
import type { Board } from "@/live/board";
import type { Failure, GameApi, Poll, Result } from "@/live/client";
import { createDayBoard, createPlan, type GamePlan } from "@/live/plan";
import type { TeamId } from "@/live/protocol";
import type { CommandBody, Review } from "@/live/screen";
import type { GameSession, SessionState } from "@/live/session";
import {
    CHANGED_AFTER_SEND,
    Confirmer,
    STALE_REVIEW,
} from "@/live/session/confirm";
import { commandOperation, prepareAction } from "@/live/session/operations";
import { isNewer } from "@/live/session/view";

import {
    board as legacyBoard,
    catalog,
    FakeEnvironment,
    FakeServer,
    invites,
    settle,
    setup,
} from "./live-session-fixtures";

const dayAfter = (date: string) =>
    new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10);
const FIRST = setup.date;
const SECOND = dayAfter(FIRST);
const THIRD = dayAfter(SECOND);
const HOURS = { startMinute: 9 * 60, endMinute: 17 * 60 };
const LATER = { startMinute: 12 * 60, endMinute: 20 * 60 };

let ids = 0;
const nextId = () =>
    `00000000-0000-4000-9000-${String(++ids).padStart(12, "0")}`;

const rejected = (status: number): Failure => ({
    kind: "rejected",
    status,
    message: `status ${status}`,
});

class DatedServer extends FakeServer {
    saved = new Map<string, Board>();
    everySaved = new Map<string, Board>();
    declare rules: FakeServer["rules"] & { dayBoard?: Board };

    constructor() {
        super();
        const planned = createPlan(catalog, setup, {
            days: [FIRST, SECOND].map((date) => ({ date, ...HOURS })),
        });
        if (!planned.ok) throw new Error("the planned days must resolve");
        this.state = {
            ...this.state,
            publicName: "Test game",
            plan: planned.plan,
        };
        for (const [key, value] of planned.boards) this.#save(key, value);
    }

    get plan(): GamePlan {
        const { plan } = this.state;
        if (!plan) throw new Error("this game has planned days");
        return plan;
    }

    #save(key: string, value: Board) {
        this.saved.set(key, value);
        this.everySaved.set(key, value);
    }

    override poll(team: TeamId, poll?: Poll): PollResult {
        return poll && poll.plan !== this.plan.version
            ? this.snapshot(team)
            : super.poll(team, poll);
    }

    override command(team: TeamId, action: Action): Result<Snapshot> {
        const { command } = action;
        let dayBoard: Board | undefined;
        if (command.type === "save-day") {
            const built = createDayBoard(
                catalog,
                this.plan.template,
                command.day,
            );
            if (built.ok) dayBoard = built.board;
        }
        this.rules = { ...this.rules, dayBoard };
        const { version } = this.plan;
        const result = super.command(team, action);
        if (dayBoard && this.plan.version > version) {
            const { date } = dayBoard.setup;
            this.#save(`${this.plan.version}-${date}`, dayBoard);
        }
        const kept = new Set(
            [this.plan.current, ...this.plan.days].map((day) => day.key),
        );
        for (const key of this.saved.keys()) {
            if (!kept.has(key)) this.saved.delete(key);
        }
        return result;
    }

    act(team: TeamId, body: CommandBody) {
        const expectedRevision = this.snapshot(team).view.revision;
        const result = this.command(team, {
            command: { ...body, id: nextId(), expectedRevision },
        });
        if (!result.ok) throw new Error(JSON.stringify(result.failure));
    }

    saveDay(date: string, hours = HOURS, replaces?: string) {
        this.act("b", save(this.plan, date, hours, replaces));
    }

    board(key?: string): Result<Board> {
        const value = this.saved.get(key ?? this.plan.current.key);
        return value
            ? { ok: true, value, at: 0 }
            : { ok: false, failure: rejected(409) };
    }
}

const save = (
    plan: GamePlan,
    date: string,
    hours = HOURS,
    replaces?: string,
): CommandBody => ({
    type: "save-day",
    day: { date, ...hours },
    ...(replaces && { replaces }),
    expectedPlanVersion: plan.version,
    feedVersion: catalog.feedVersion,
});

const startOn = (plan: GamePlan, date: string): CommandBody => ({
    type: "start",
    dayKey: keyOf(plan, date),
    expectedPlanVersion: plan.version,
});

function keyOf(plan: GamePlan, date: string): string {
    const day = plan.days.find((planned) => planned.date === date);
    if (!day) throw new Error(`${date} is not planned`);
    return day.key;
}

type BoardCall = {
    key: string | undefined;
    signal: AbortSignal | undefined;
    deliver: () => void;
};

class Phone extends FakeEnvironment {
    boardCalls: BoardCall[] = [];
    boardFailures: Failure[] = [];
    holdBoards = false;

    constructor(readonly game: DatedServer) {
        super(game);
    }

    override get gameApi(): GameApi {
        return {
            ...super.gameApi,
            board: (_invite, signal, key) => {
                const failure = this.boardFailures.shift();
                const result: Result<Board> = failure
                    ? { ok: false, failure }
                    : this.game.board(key);
                return new Promise((resolve) => {
                    const deliver = () => resolve(result);
                    signal?.addEventListener("abort", () =>
                        resolve({ ok: false, failure: { kind: "aborted" } }),
                    );
                    this.boardCalls.push({ key, signal, deliver });
                    if (!this.holdBoards) deliver();
                });
            },
        };
    }

    get boardKeys() {
        return this.boardCalls.map((call) => call.key);
    }

    get sent() {
        return this.api.pending("command").map((call) => call.action);
    }
}

function ready(session: GameSession) {
    const state = session.getState();
    if (state.stage !== "ready") throw new Error(`not ready: ${state.stage}`);
    return state;
}

const planOf = (session: GameSession): GamePlan => {
    const { plan } = ready(session).snapshot.view;
    if (!plan) throw new Error("the view has no plan");
    return plan;
};

function open(
    server: DatedServer,
    team: TeamId = "a",
    boardFailures: Failure[] = [],
) {
    const env = new Phone(server);
    env.boardFailures.push(...boardFailures);
    const session = env.session(invites[team]);
    const states: SessionState[] = [];
    session.subscribe(() => {
        const state = session.getState();
        states.push(state);
        if (state.stage !== "ready") return;
        const key = state.snapshot.view.plan?.current.key ?? "";
        expect(state.board).toBe(server.everySaved.get(key));
    });
    session.start();
    return { env, session, states };
}

async function opened(server: DatedServer, team: TeamId = "a") {
    const phone = open(server, team);
    await settle();
    ready(phone.session);
    return phone;
}

function action(session: GameSession, body: CommandBody): Action {
    const { revision } = ready(session).snapshot.view;
    return { command: { ...body, id: nextId(), expectedRevision: revision } };
}

const LOCK: CommandBody = {
    type: "lock",
    stationId: legacyBoard.stops[0].id,
};

describe("opening a game with planned days", () => {
    test("pairs the view with the board of the day it names", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const key = keyOf(server.plan, FIRST);
        expect(ready(session).board).toBe(server.saved.get(key));
        expect(ready(session).link).toBe("online");
        expect(env.boardKeys).toEqual([key]);
    });

    test("reviewing a saved day leaves the round on its own board", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const { loadDayBoard } = session;
        const first = keyOf(server.plan, FIRST);
        const second = keyOf(server.plan, SECOND);
        const { signal } = new AbortController();
        const current = ready(session);
        expect(await loadDayBoard(first, signal)).toBe(current.board);
        expect(env.boardKeys).toEqual([first]);

        env.boardFailures.push({ kind: "network" });
        await expect(loadDayBoard(second, signal)).rejects.toThrow();
        expect(await loadDayBoard(second, signal)).toBe(
            server.saved.get(second),
        );
        expect(ready(session)).toBe(current);
    });

    test("a date edited between the view and its board opens on the edited day", async () => {
        const server = new DatedServer();
        const phone = new Phone(server);
        phone.api.hold.add("snapshot");
        const session = phone.session(invites.a);
        session.start();
        server.saveDay(FIRST, LATER, FIRST);
        phone.api.hold.clear();
        phone.api.pending("snapshot")[0].deliver();
        await settle();
        const key = keyOf(server.plan, FIRST);
        expect(planOf(session).current.key).toBe(key);
        expect(ready(session).board).toBe(server.saved.get(key));
        expect(phone.boardKeys).toEqual([`0-${FIRST}`, key]);
    });

    test("a board that doesn't arrive is asked for again, with backoff", async () => {
        const server = new DatedServer();
        const { env, session } = open(server, "a", [
            { kind: "timeout" },
            { kind: "offline" },
        ]);
        await settle();
        expect(session.getState()).toMatchObject({
            stage: "joining",
            link: "unreachable",
            problem: "The game didn't load. Trying again.",
        });
        expect(env.nextTimer()).toBe(10_000);
        await env.advance(10_000);
        expect(session.getState()).toMatchObject({
            stage: "joining",
            link: "offline",
        });
        expect(env.nextTimer()).toBe(20_000);
        await env.advance(20_000);
        expect(ready(session).link).toBe("online");
        expect(env.nextTimer()).toBe(5_000);
    });

    test.each([401, 403, 404, 410] as const)(
        "a %i for the board closes the game on this phone",
        async (status) => {
            const { env, session } = open(new DatedServer(), "a", [
                rejected(status),
            ]);
            await settle();
            expect(session.getState()).toMatchObject({
                stage: "ended",
                status,
            });
            expect(env.nextTimer()).toBeNull();
            session.refresh();
            expect(env.api.pending("snapshot")).toHaveLength(1);
        },
    );

    test("a server that keeps refusing the key is not asked in a loop", async () => {
        const server = new DatedServer();
        const refusals = Array<Failure>(50).fill(rejected(409));
        const { env, session } = open(server, "a", refusals);
        for (let i = 0; i < 20; i++) await settle();
        const asked = env.boardCalls.length;
        expect(asked).toBeGreaterThan(1);
        expect(asked).toBeLessThanOrEqual(5);
        expect(session.getState()).toMatchObject({
            stage: "joining",
            link: "unreachable",
        });
        expect(env.nextTimer()).toBeGreaterThanOrEqual(10_000);
        env.boardFailures = [];
        await env.advance(env.nextTimer() ?? 0);
        expect(ready(session).link).toBe("online");
    });
});

describe("editing days", () => {
    test("an edit to another day arrives with the next poll and no download", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const before = ready(session);
        server.saveDay(THIRD);
        await env.advance(5_000);
        expect(planOf(session).days.map((day) => day.date)).toEqual([
            FIRST,
            SECOND,
            THIRD,
        ]);
        expect(ready(session).snapshot.view.revision).toBe(
            before.snapshot.view.revision,
        );
        expect(ready(session).board).toBe(before.board);
        expect(env.boardCalls).toHaveLength(1);
        await env.advance(15_000);
        expect(env.api.pending("snapshot").at(-1)?.poll).toEqual({
            since: 0,
            phase: "lobby",
            plan: 1,
        });
        expect(env.boardCalls).toHaveLength(1);
        const { snapshot } = ready(session);
        await env.advance(5_000);
        expect(ready(session).snapshot).toBe(snapshot);
    });

    test("the same date under a new key waits for its own board", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const before = ready(session);
        const synced = session.syncedAt();
        env.holdBoards = true;
        server.saveDay(FIRST, LATER, FIRST);
        server.now += 5_000;
        await env.advance(5_000);
        expect(ready(session)).toEqual({ ...before, link: "checking" });
        expect(session.syncedAt()).toBe(synced);
        env.boardCalls[1].deliver();
        await settle();
        expect(planOf(session).current).toMatchObject(LATER);
        expect(ready(session).board).not.toBe(before.board);
        expect(ready(session).link).toBe("online");
        expect(session.syncedAt()).toBe(server.now);
    });

    test("a slow poll never brings back an older plan", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.api.hold.add("snapshot");
        server.saveDay(THIRD);
        session.refresh();
        const slow = env.api.pending("snapshot").at(-1);
        server.act("b", {
            type: "remove-day",
            date: SECOND,
            expectedPlanVersion: server.plan.version,
        });
        const body = save(server.plan, SECOND, LATER);
        expect(await session.send(action(session, body))).toEqual({
            kind: "done",
        });
        const newest = ready(session).snapshot;
        expect(planOf(session).version).toBe(3);
        slow?.deliver();
        await settle();
        expect(ready(session).snapshot).toBe(newest);
    });

    test("a view meant for the other team is never shown", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server, "b");
        server.act("a", startOn(server.plan, FIRST));
        await env.advance(5_000);
        const { snapshot } = ready(session);
        server.act("a", LOCK);
        server.saveDay(THIRD);
        server.teamOf = () => "a";
        await env.advance(5_000);
        expect(ready(session).snapshot).toBe(snapshot);
        expect(ready(session).link).toBe("unreachable");
    });

    test("only the newest day's board is kept when dates change twice", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.holdBoards = true;
        server.saveDay(FIRST, LATER, FIRST);
        await env.advance(5_000);
        server.saveDay(FIRST, HOURS, FIRST);
        await env.advance(5_000);
        const [, replaced, wanted] = env.boardCalls;
        expect(replaced.signal?.aborted).toBe(true);
        expect(wanted.key).toBe(keyOf(server.plan, FIRST));
        expect(ready(session).link).toBe("checking");
        expect(env.nextTimer()).toBe(5_000);
        expect(planOf(session).version).toBe(0);
        wanted.deliver();
        await settle();
        expect(planOf(session).version).toBe(2);
        expect(env.boardCalls).toHaveLength(3);
    });

    test("removing the day being played leaves the round and its board alone", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        await session.send(action(session, startOn(server.plan, FIRST)));
        const { board } = ready(session);
        server.act("b", {
            type: "remove-day",
            date: FIRST,
            expectedPlanVersion: server.plan.version,
        });
        await env.advance(5_000);
        expect(planOf(session).days.map((day) => day.date)).toEqual([SECOND]);
        expect(planOf(session).current.date).toBe(FIRST);
        expect(ready(session).board).toBe(board);
        expect(env.boardCalls).toHaveLength(1);
        expect(await session.send(action(session, LOCK))).toEqual({
            kind: "done",
        });
    });
});

describe("starting on another day", () => {
    test("an accepted start is done at once and shows with its own board", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const lobby = ready(session);
        env.holdBoards = true;
        const start = action(session, startOn(server.plan, SECOND));
        expect(await session.send(start)).toEqual({ kind: "done" });
        expect(ready(session)).toEqual({ ...lobby, link: "checking" });

        expect(await session.send(action(session, LOCK))).toEqual({
            kind: "failed",
            message: STALE_REVIEW,
        });
        expect(env.sent).toEqual([start]);

        server.act("a", LOCK);
        await env.advance(5_000);
        env.boardCalls[1].deliver();
        await settle();
        const { view } = ready(session).snapshot;
        expect(view.phase).toBe("hiding");
        expect(view.role === "hider" && view.lock?.stationId).toBe(
            legacyBoard.stops[0].id,
        );
        expect(ready(session).board.setup.date).toBe(SECOND);
        expect(ready(session).link).toBe("online");
        expect(env.boardCalls).toHaveLength(2);
    });

    test("nothing new can be sent from a listener that hears of the change first", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.holdBoards = true;
        const start = action(session, startOn(server.plan, SECOND));
        const lock = action(session, LOCK);
        const answers: unknown[] = [];
        const synced = session.syncedAt();
        session.subscribe(() => {
            expect(session.syncedAt()).toBe(synced);
            void session.send(lock).then((outcome) => answers.push(outcome));
        });
        server.now += 1_000;
        await session.send(start);
        await settle();
        expect(answers).toEqual([{ kind: "failed", message: STALE_REVIEW }]);
        expect(env.sent).toEqual([start]);
    });

    test("a board that fails after the start is retried without starting again", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.boardFailures.push(
            { kind: "timeout" },
            { kind: "server", status: 500 },
        );
        const start = action(session, startOn(server.plan, SECOND));
        expect(await session.send(start)).toEqual({ kind: "done" });
        const gaps: (number | null)[] = [];
        for (let i = 0; i < 2; i++) {
            await settle();
            expect(ready(session).link).toBe("unreachable");
            expect(ready(session).snapshot.view.phase).toBe("lobby");
            gaps.push(env.nextTimer());
            await env.advance(gaps[i] ?? 0);
        }
        expect(gaps).toEqual([10_000, 20_000]);
        expect(ready(session).snapshot.view.phase).toBe("hiding");
        expect(ready(session).link).toBe("online");
        expect(env.nextTimer()).toBe(5_000);
        expect(env.sent).toEqual([start]);
    });

    test("a start with a lost reply can still be confirmed while its board loads", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const start = action(session, startOn(server.plan, SECOND));
        expect(server.command("a", start).ok).toBe(true);
        env.api.failures.command.push({ kind: "timeout" });
        expect(await session.send(start)).toMatchObject({ kind: "retry" });
        env.holdBoards = true;
        session.refresh();
        await settle();
        expect(ready(session).link).toBe("checking");
        expect(await session.send(start)).toEqual({ kind: "done" });
        expect(env.boardCalls).toHaveLength(2);
        env.boardCalls[1].deliver();
        await settle();
        expect(ready(session).snapshot.view.phase).toBe("hiding");
    });

    test("swapping roles goes back to the first day without downloading it again", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        const first = ready(session).board;
        await session.send(action(session, startOn(server.plan, SECOND)));
        await settle();
        await session.send(action(session, LOCK));
        server.now += 61_000;
        await session.send(action(session, { type: "finish" }));
        expect(ready(session).board.setup.date).toBe(SECOND);
        await session.send(action(session, { type: "swap" }));
        expect(ready(session).snapshot.view.roundNumber).toBe(2);
        expect(ready(session).board).toBe(first);
        expect(env.boardCalls).toHaveLength(2);
    });
});

describe("leaving and coming back", () => {
    test("a stopped session drops the board it was waiting for", async () => {
        const server = new DatedServer();
        const { env, session, states } = await opened(server);
        env.holdBoards = true;
        await session.send(action(session, startOn(server.plan, SECOND)));
        session.stop();
        const seen = states.length;
        expect(env.boardCalls[1].signal?.aborted).toBe(true);
        env.boardCalls[1].deliver();
        await env.advance(60_000);
        expect(states).toHaveLength(seen);
        expect(env.nextTimer()).toBeNull();
        expect(env.api.pending("snapshot")).toHaveLength(1);
    });

    test("a late board does not reopen a game that ended", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.holdBoards = true;
        await session.send(action(session, startOn(server.plan, SECOND)));
        env.api.failures.snapshot.push(rejected(410));
        await env.advance(5_000);
        expect(session.getState().stage).toBe("ended");
        env.boardCalls[1].deliver();
        await env.advance(60_000);
        expect(session.getState().stage).toBe("ended");
        expect(env.nextTimer()).toBeNull();
    });

    test("a start accepted after the game ended here leaves nothing running", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.api.hold.add("command");
        const sent = session.send(
            action(session, startOn(server.plan, SECOND)),
        );
        env.api.failures.snapshot.push(rejected(404));
        await env.advance(5_000);
        env.api.pending("command")[0].deliver();
        await sent;
        expect(session.getState().stage).toBe("ended");
        expect(env.boardCalls).toHaveLength(1);
        expect(env.nextTimer()).toBeNull();
    });

    test("a board that lands as the phone wakes waits for the view to be checked", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        env.holdBoards = true;
        await session.send(action(session, startOn(server.plan, SECOND)));
        env.shown = false;
        session.hidden();
        await env.advance(60_000);
        env.shown = true;
        env.api.hold.add("snapshot");
        session.shown();
        env.boardCalls[1].deliver();
        await settle();
        expect(ready(session).board.setup.date).toBe(SECOND);
        expect(ready(session).link).toBe("checking");
        env.api.pending("snapshot").at(-1)?.deliver();
        await settle();
        expect(ready(session).link).toBe("online");
    });

    test("a download lost in the background starts again when the phone returns", async () => {
        const server = new DatedServer();
        const { env, session } = await opened(server);
        server.saveDay(FIRST, LATER, FIRST);
        env.boardFailures.push({ kind: "network" });
        session.refresh();
        env.shown = false;
        session.hidden();
        await settle();
        expect(env.nextTimer()).toBeNull();
        await env.advance(120_000);
        expect(env.boardCalls).toHaveLength(2);
        expect(planOf(session).version).toBe(0);
        env.shown = true;
        session.shown();
        await settle();
        expect(planOf(session).version).toBe(1);
        expect(ready(session).link).toBe("online");
    });
});

describe("reviews of planned days", () => {
    const REVIEW: Review = { title: "Sure?", detail: "", confirm: "Yes" };

    async function reviewing(
        server: DatedServer,
        body: (plan: GamePlan) => CommandBody,
        prepare: (session: GameSession) => Promise<unknown> = async () => {},
    ) {
        const { env, session } = await opened(server);
        await prepare(session);
        const confirmer = new Confirmer();
        session.subscribe(() => confirmer.check());
        const before = env.sent.length;
        void confirmer.ask(
            commandOperation(session, REVIEW, (view) =>
                prepareAction(
                    view,
                    body(planOf(session)),
                    nextId(),
                    undefined,
                    undefined,
                ),
            ),
        );
        const sent = () => env.sent.length - before;
        return { env, session, confirmer, sent };
    }

    test.each<[string, (plan: GamePlan) => CommandBody]>([
        ["a start", (plan) => startOn(plan, FIRST)],
        ["a new day", (plan) => save(plan, dayAfter(THIRD))],
        [
            "a removed day",
            (plan) => ({
                type: "remove-day",
                date: SECOND,
                expectedPlanVersion: plan.version,
            }),
        ],
    ])("%s is closed once a teammate edits the days", async (_name, body) => {
        const server = new DatedServer();
        const { env, confirmer, sent } = await reviewing(server, body);
        server.saveDay(THIRD);
        await env.advance(5_000);
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: STALE_REVIEW,
        });
        await confirmer.confirm();
        expect(sent()).toBe(0);
    });

    test("an unchanged plan lets the start through", async () => {
        const server = new DatedServer();
        const { env, session, confirmer, sent } = await reviewing(
            server,
            (plan) => startOn(plan, FIRST),
        );
        await env.advance(10_000);
        await confirmer.confirm();
        expect(confirmer.getState()).toBeNull();
        expect(sent()).toBe(1);
        expect(ready(session).snapshot.view.phase).toBe("hiding");
    });

    test("a day reviewed against an older plan is not sent", async () => {
        const server = new DatedServer();
        const opening = server.plan;
        server.saveDay(THIRD);
        const { confirmer, sent } = await reviewing(server, () =>
            save(opening, SECOND, LATER, SECOND),
        );
        await confirmer.confirm();
        expect(confirmer.getState()?.stage).toBe("failed");
        expect(sent()).toBe(0);
    });

    test("a review closes as soon as the start is known, before its board is here", async () => {
        const server = new DatedServer();
        const { env, confirmer, sent } = await reviewing(server, (plan) =>
            startOn(plan, FIRST),
        );
        env.holdBoards = true;
        server.act("a", startOn(server.plan, SECOND));
        await env.advance(5_000);
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: STALE_REVIEW,
        });
        await confirmer.confirm();
        expect(sent()).toBe(0);
    });

    test("an unconfirmed start stays retryable after the days change", async () => {
        const server = new DatedServer();
        const { env, confirmer, sent } = await reviewing(server, (plan) =>
            startOn(plan, FIRST),
        );
        env.api.failures.command.push({ kind: "timeout" });
        await confirmer.confirm();
        server.saveDay(THIRD);
        await env.advance(5_000);
        expect(confirmer.getState()).toMatchObject({
            stage: "retry",
            message: CHANGED_AFTER_SEND,
        });
        await confirmer.confirm();
        expect(sent()).toBe(2);
    });

    test("editing dates during a round leaves a lock, a question and an answer alone", async () => {
        const server = new DatedServer();
        const lock = await reviewing(
            server,
            () => LOCK,
            (session) =>
                session.send(action(session, startOn(server.plan, FIRST))),
        );
        server.saveDay(THIRD);
        await lock.env.advance(5_000);
        expect(planOf(lock.session).version).toBe(1);
        expect(lock.confirmer.getState()?.stage).toBe("review");
        await lock.confirmer.confirm();
        expect(lock.confirmer.getState()).toBeNull();
        expect(ready(lock.session).snapshot.view).toHaveProperty("lock");

        server.now += 61_000;
        server.act("b", {
            type: "ask",
            question: { kind: "manual", text: "Are you near water?" },
        });
        const answer = await reviewing(server, () => ({
            type: "answer",
            questionSeq: 1,
            answer: { type: "text", text: "Yes" },
        }));
        server.act("b", {
            type: "remove-day",
            date: FIRST,
            expectedPlanVersion: server.plan.version,
        });
        await answer.env.advance(5_000);
        expect(planOf(answer.session).version).toBe(2);
        await answer.confirmer.confirm();
        expect(answer.confirmer.getState()).toBeNull();
        expect(
            ready(answer.session).snapshot.view.exchanges[0].reply,
        ).toBeDefined();
    });
});

describe("games without planned days", () => {
    test("ask for the board and polls exactly as before", async () => {
        const env = new FakeEnvironment(new FakeServer());
        const boards: unknown[][] = [];
        const { gameApi } = env;
        Object.defineProperty(env, "gameApi", {
            value: {
                ...gameApi,
                board: (...args: Parameters<GameApi["board"]>) => {
                    boards.push(args);
                    return gameApi.board(...args);
                },
            } satisfies GameApi,
        });
        const session = env.session(invites.a);
        env.api.failures.board.push({ kind: "network" });
        session.start();
        await settle();
        expect(session.getState()).toMatchObject({
            stage: "joining",
            link: "unreachable",
        });
        expect(env.nextTimer()).toBe(10_000);
        await env.advance(10_000);
        expect(ready(session).board).toBe(legacyBoard);
        await env.advance(5_000);
        expect(boards.map(([, , key]) => key)).toEqual([undefined, undefined]);
        expect(env.api.pending("snapshot").at(-1)?.poll).toStrictEqual({
            since: 0,
            phase: "lobby",
        });
    });
});

describe("which view is newer", () => {
    const at = (revision: number, version: number, phase = "hiding") => {
        const server = new DatedServer();
        const { view } = server.snapshot("a");
        return {
            ...view,
            revision,
            phase,
            plan: { ...server.plan, version },
        } as typeof view;
    };

    test("round progress and plan edits each count, and neither may go back", () => {
        expect(isNewer(at(1, 1), at(1, 1))).toBe(false);
        expect(isNewer(at(1, 1), at(2, 1))).toBe(true);
        expect(isNewer(at(1, 1), at(1, 2))).toBe(true);
        expect(isNewer(at(1, 1), at(1, 1, "seeking"))).toBe(true);
        expect(isNewer(at(1, 1, "finished"), at(2, 1, "lobby"))).toBe(true);
        expect(isNewer(at(2, 1), at(1, 5))).toBe(false);
        expect(isNewer(at(1, 2), at(5, 1))).toBe(false);
        expect(isNewer(at(1, 1, "seeking"), at(1, 2))).toBe(false);
    });
});
