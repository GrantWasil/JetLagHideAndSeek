import { afterEach, describe, expect, test, vi } from "vitest";

import { createRequestSchema } from "@/live/api";
import { createClient, type GameApi } from "@/live/client";
import type { Review } from "@/live/screen";
import type { GameSession } from "@/live/session";
import {
    CHANGED_AFTER_SEND,
    Confirmer,
    type Operation,
    type Outcome,
    STALE_REVIEW,
} from "@/live/session/confirm";
import { newCreateRequest, teamInvites } from "@/live/session/invite";
import {
    commandOperation,
    createOperation,
    createReview,
    prepareAction,
    rememberTeam,
} from "@/live/session/operations";
import { openStore } from "@/live/session/store";

import {
    FakeEnvironment,
    FakeServer,
    invites,
    settle,
    setup,
} from "./live-session-fixtures";

const preview = {
    stops: Array.from({ length: 42 }, (_, i) => ({
        id: String(i),
        name: `Stop ${i}`,
        lat: 39.74,
        lng: -105,
        mode: "bus" as const,
        routeIds: ["15"],
    })),
    startStop: {
        id: "34237",
        name: "Lakewood-Wadsworth Station",
        lat: 39.74,
        lng: -105.08,
        mode: "rail" as const,
    },
};

const REVIEW: Review = {
    title: "Start hiding?",
    detail: "Team B sees the countdown.",
    confirm: "Start hiding",
};

function deferred() {
    let resolve: (outcome: Outcome) => void = () => {};
    const promise = new Promise<Outcome>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function operation(outcomes: Outcome[], stale = () => false) {
    const run = vi.fn(
        async () => outcomes.shift() ?? { kind: "done" as const },
    );
    const op: Operation = { review: REVIEW, run, stale };
    return { op, run };
}

describe("one confirmation at a time", () => {
    test("resolves true only after the server confirmed", async () => {
        const confirmer = new Confirmer();
        const gate = deferred();
        const run = vi.fn(() => gate.promise);
        const result = confirmer.ask({ review: REVIEW, run });
        expect(confirmer.getState()).toEqual({
            stage: "review",
            review: REVIEW,
        });
        const sent = confirmer.confirm();
        expect(confirmer.getState()?.stage).toBe("sending");
        let settled = false;
        void result.then(() => (settled = true));
        await settle();
        expect(settled).toBe(false);
        gate.resolve({ kind: "done" });
        await sent;
        expect(await result).toBe(true);
        expect(confirmer.getState()).toBeNull();
    });

    test("a double tap sends once and a second request is refused while one is open", async () => {
        const confirmer = new Confirmer();
        const { op, run } = operation([{ kind: "done" }]);
        const first = confirmer.ask(op);
        expect(await confirmer.ask(operation([]).op)).toBe(false);
        await Promise.all([confirmer.confirm(), confirmer.confirm()]);
        expect(run).toHaveBeenCalledTimes(1);
        expect(await first).toBe(true);
    });

    test("cancel resolves false and is ignored while sending", async () => {
        const confirmer = new Confirmer();
        const cancelled = confirmer.ask(operation([]).op);
        confirmer.cancel();
        expect(await cancelled).toBe(false);

        const gate = deferred();
        const sending = confirmer.ask({
            review: REVIEW,
            run: () => gate.promise,
        });
        const sent = confirmer.confirm();
        confirmer.cancel();
        expect(confirmer.getState()?.stage).toBe("sending");
        gate.resolve({ kind: "failed", message: "That is not possible." });
        await sent;
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: "That is not possible.",
        });
        confirmer.cancel();
        expect(await sending).toBe(false);
    });

    test("nothing is sent until the player confirms", async () => {
        const confirmer = new Confirmer();
        const { op, run } = operation([]);
        void confirmer.ask(op);
        await settle();
        expect(run).not.toHaveBeenCalled();
    });

    test("a request that can't be sent opens straight to its explanation", async () => {
        const confirmer = new Confirmer();
        const run = vi.fn(async (): Promise<Outcome> => ({ kind: "done" }));
        const result = confirmer.ask({
            review: REVIEW,
            run,
            problem: "Too big.",
        });
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: "Too big.",
        });
        await confirmer.confirm();
        expect(run).not.toHaveBeenCalled();
        confirmer.cancel();
        expect(await result).toBe(false);
    });
});

describe("stale reviews", () => {
    test("a newer view closes the review with an explanation and nothing is sent", async () => {
        const confirmer = new Confirmer();
        let stale = false;
        const { op, run } = operation([], () => stale);
        const result = confirmer.ask(op);
        stale = true;
        confirmer.check();
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: STALE_REVIEW,
        });
        await confirmer.confirm();
        expect(run).not.toHaveBeenCalled();
        confirmer.cancel();
        expect(await result).toBe(false);
    });

    test("a review that went stale just before the tap is not sent", async () => {
        const confirmer = new Confirmer();
        const { op, run } = operation([], () => true);
        void confirmer.ask(op);
        await confirmer.confirm();
        expect(run).not.toHaveBeenCalled();
        expect(confirmer.getState()?.stage).toBe("failed");
    });

    test("after an unconfirmed send, a change keeps the same retry available", async () => {
        const confirmer = new Confirmer();
        let stale = false;
        const { op, run } = operation(
            [
                {
                    kind: "retry",
                    message:
                        "We couldn't confirm that it went through. Trying again won't repeat it.",
                },
            ],
            () => stale,
        );
        const result = confirmer.ask(op);
        await confirmer.confirm();
        expect(confirmer.getState()?.stage).toBe("retry");
        stale = true;
        confirmer.check();
        expect(confirmer.getState()).toMatchObject({
            stage: "retry",
            message: CHANGED_AFTER_SEND,
        });
        await confirmer.confirm();
        expect(run).toHaveBeenCalledTimes(2);
        expect(await result).toBe(true);
    });
});

describe("commands through the session", () => {
    async function readySession(server: FakeServer) {
        const env = new FakeEnvironment(server);
        const session = env.session(invites.a);
        session.start();
        await settle();
        return { env, session };
    }

    test("retry sends the exact same id, payload, photo and reviewed revision", async () => {
        const server = new FakeServer();
        const { env, session } = await readySession(server);
        const confirmer = new Confirmer();
        session.subscribe(() => confirmer.check());
        const id = "6a1b4c4e-0f43-4c47-9f8d-5d41e2f0c001";
        const result = confirmer.ask(
            commandOperation(session, REVIEW, (view) =>
                prepareAction(view, { type: "start" }, id, "Sam", undefined),
            ),
        );
        env.api.failures.command.push({ kind: "network" });
        await confirmer.confirm();
        expect(confirmer.getState()?.stage).toBe("retry");
        await confirmer.confirm();
        expect(await result).toBe(true);
        const sent = env.api.pending("command").map((call) => call.action);
        expect(sent).toHaveLength(2);
        expect(sent[0]).toBe(sent[1]);
        expect(sent[0]).toEqual({
            command: { type: "start", id, expectedRevision: 0, by: "Sam" },
        });
    });

    test("two teammates reviewing the same move: the second is closed as stale", async () => {
        const server = new FakeServer();
        const first = await readySession(server);
        const second = await readySession(server);
        const mine = new Confirmer();
        const theirs = new Confirmer();
        second.session.subscribe(() => theirs.check());
        const make = (session: GameSession, id: string) =>
            commandOperation(session, REVIEW, (view) =>
                prepareAction(
                    view,
                    { type: "start" },
                    id,
                    undefined,
                    undefined,
                ),
            );
        const won = mine.ask(
            make(first.session, "6a1b4c4e-0f43-4c47-9f8d-5d41e2f0c002"),
        );
        const lost = theirs.ask(
            make(second.session, "6a1b4c4e-0f43-4c47-9f8d-5d41e2f0c003"),
        );
        await mine.confirm();
        expect(await won).toBe(true);
        second.session.refresh();
        await settle();
        expect(theirs.getState()).toMatchObject({
            stage: "failed",
            message: STALE_REVIEW,
        });
        await theirs.confirm();
        expect(second.env.api.pending("command")).toHaveLength(0);
        theirs.cancel();
        expect(await lost).toBe(false);
    });

    test("prepareAction adds the envelope and rejects what the server would refuse", () => {
        const server = new FakeServer();
        const view = server.snapshot("a").view;
        const id = "6a1b4c4e-0f43-4c47-9f8d-5d41e2f0c004";
        expect(
            prepareAction(view, { type: "start" }, id, undefined, undefined),
        ).toEqual({
            command: { type: "start", id, expectedRevision: 0 },
        });
        expect(
            prepareAction(
                view,
                {
                    type: "answer",
                    questionSeq: 1,
                    answer: { type: "text", text: "x" },
                },
                id,
                undefined,
                "A".repeat(700_000),
            ),
        ).toBe("The photo is larger than 480 KB. Choose a smaller photo.");
        expect(
            prepareAction(view, { type: "start" }, id, undefined, "AAAA"),
        ).toMatch(/can't be sent/);
        expect(
            prepareAction(
                view,
                {
                    type: "ask",
                    question: { kind: "manual", text: "x".repeat(501) },
                },
                id,
                undefined,
                undefined,
            ),
        ).toMatch(/can't be sent/);
    });
});

describe("creating a game", () => {
    function memory(): Storage {
        const data = new Map<string, string>();
        return {
            get length() {
                return data.size;
            },
            clear: () => data.clear(),
            getItem: (key) => data.get(key) ?? null,
            key: (i) => [...data.keys()][i] ?? null,
            removeItem: (key) => void data.delete(key),
            setItem: (key, value) => void data.set(key, value),
        };
    }

    const request = newCreateRequest(setup, crypto);

    const html = (status: number) => () =>
        new Response("Please try again later.", {
            status,
            headers: { "Content-Type": "text/html" },
        });
    const lost = () => {
        throw new TypeError("Failed to fetch");
    };
    const refused = () =>
        Response.json({ error: "The request is not valid." }, { status: 400 });
    const replayed = () => Response.json({ gameId: request.gameId });

    function network(...replies: (() => Response)[]) {
        const sent: unknown[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init: RequestInit) => {
                sent.push(JSON.parse(String(init.body)));
                return replies[sent.length - 1]();
            }),
        );
        return sent;
    }

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test.each([408, 425, 429, 403])(
        "a proxy's %i on a retry keeps both links until the game answers",
        async (status) => {
            const sent = network(lost, html(status), html(status), replayed);
            const local = memory();
            const first = openStore(local, memory());
            const confirmer = new Confirmer();
            const review = createReview(setup);
            const result = confirmer.ask(
                createOperation(createClient(), first, request, review),
            );
            await confirmer.confirm();
            await confirmer.confirm();
            expect(confirmer.getState()?.stage).toBe("retry");
            confirmer.cancel();
            expect(await result).toBe(false);

            const later = openStore(local, memory());
            const saved = later.savedCreation();
            expect(saved).toEqual({ request, created: false });
            const finish = createOperation(
                createClient(),
                later,
                saved?.request ?? request,
                review,
            );
            expect((await finish.run()).kind).toBe("retry");
            expect(later.creations()).toEqual([{ request, created: false }]);
            expect(await finish.run()).toEqual({ kind: "done" });
            expect(sent).toEqual([request, request, request, request]);
            expect(later.creations()).toEqual([{ request, created: true }]);
        },
    );

    test.each([
        ["unanswered", html(429), "retry"],
        ["refused", refused, "failed"],
    ])(
        "a retry that is %s keeps the links another tab confirmed",
        async (_, reply, kind) => {
            network(lost, reply);
            const local = memory();
            const store = openStore(local, memory());
            const op = createOperation(
                createClient(),
                store,
                request,
                createReview(setup),
            );
            await op.run();
            const other = openStore(local, memory());
            other.saveCreation({ request, created: true });
            expect((await op.run()).kind).toBe(kind);
            expect(store.creations()).toEqual([{ request, created: true }]);
        },
    );

    test("an unanswered retry does not bring back a game another tab joined", async () => {
        network(lost, html(429));
        const local = memory();
        const store = openStore(local, memory());
        const op = createOperation(
            createClient(),
            store,
            request,
            createReview(setup),
        );
        await op.run();
        const { a } = teamInvites(request);
        const unsubscribe = vi.fn();
        rememberTeam(openStore(local, memory()), { unsubscribe }, a, "a");
        expect((await op.run()).kind).toBe("retry");
        expect(store.creations()).toEqual([]);
        expect(store.savedGames()).toEqual([{ invite: a, team: "a" }]);
    });

    test("the same request is stored before sending and replayed on retry", async () => {
        const store = openStore(memory(), memory());
        const sent: unknown[] = [];
        const results = [
            { ok: false as const, failure: { kind: "timeout" as const } },
            { ok: true as const, value: "replayed" as const, at: 0 },
        ];
        const api = {
            create: vi.fn(async (body: unknown) => {
                sent.push(body);
                expect(store.savedCreation()).toEqual({
                    request,
                    created: false,
                });
                return results.shift() ?? results[0];
            }),
        } as Pick<GameApi, "create"> as GameApi;
        const confirmer = new Confirmer();
        const result = confirmer.ask(
            createOperation(api, store, request, createReview(setup)),
        );
        await confirmer.confirm();
        expect(confirmer.getState()?.stage).toBe("retry");
        expect(store.savedCreation()).toEqual({ request, created: false });
        await confirmer.confirm();
        expect(await result).toBe(true);
        expect(sent).toEqual([request, request]);
        expect(store.savedCreation()).toEqual({ request, created: true });
    });

    test("a definite rejection forgets the pending game", async () => {
        const store = openStore(memory(), memory());
        const api = {
            create: async () => ({
                ok: false as const,
                failure: {
                    kind: "rejected" as const,
                    status: 400,
                    message: "Choose a date the transit schedule covers.",
                },
            }),
        } as Pick<GameApi, "create"> as GameApi;
        const confirmer = new Confirmer();
        void confirmer.ask(
            createOperation(api, store, request, createReview(setup)),
        );
        await confirmer.confirm();
        expect(confirmer.getState()).toMatchObject({
            stage: "failed",
            message: "Choose a date the transit schedule covers.",
        });
        expect(store.savedCreation()).toBeNull();
    });

    test("a creation request is valid and the review names its consequence", () => {
        expect(createRequestSchema.safeParse(request).success).toBe(true);
        const { startStop, ...board } = preview;
        const review = createReview(setup, board);
        expect(review.title).toBe("Create this game?");
        expect(review.confirm).toBe("Create game");
        expect(review.detail).toContain("42 stops");
        expect(review.detail).toContain("1-minute hiding period");
        expect(review.detail).toContain("one invite link for each team");
        expect(review.detail).not.toMatch(/\bstart\b/i);

        const meeting = { ...setup, startStopId: startStop.id };
        const named = createReview(meeting, preview).detail;
        expect(named).toContain("Start: Lakewood-Wadsworth Station");
        expect(named).toContain("Both teams will see the start");
        expect(createReview(meeting).detail).toContain(
            "Both teams will see the start",
        );
    });
});
