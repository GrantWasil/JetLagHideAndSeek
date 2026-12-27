import { describe, expect, it } from "vitest";

import {
    type Command,
    commandSchema,
    seekerViewSchema,
    type TeamId,
    teamViewSchema,
} from "@/live/protocol";
import {
    checkDuplicate,
    createGame,
    decide,
    type GameState,
    gameStateSchema,
    phaseAt,
    projectView,
    type RoundRules,
    visibleRevision,
} from "@/live/round";

const START = Date.UTC(2026, 11, 21, 19, 0, 0);
const MINUTE = 60_000;
const DEADLINE = START + 30 * MINUTE;
const STATION = "34510";
const OTHER_STATION = "33727";
const rules: RoundRules = {
    hidingMinutes: 30,
    eligibleStopIds: new Set([STATION, OTHER_STATION]),
};
const CENTER = { lat: 39.7539, lng: -105.0002 };

let counter = 0;
const nextId = () =>
    `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;

type WithoutEnvelope<T> = T extends unknown
    ? Omit<T, "id" | "expectedRevision">
    : never;
type Body = WithoutEnvelope<Command>;

function command(state: GameState, team: TeamId, body: Body): Command {
    return commandSchema.parse({
        ...body,
        id: nextId(),
        expectedRevision: visibleRevision(state, team),
    });
}

function run(
    state: GameState,
    team: TeamId,
    body: Body,
    now: number,
): GameState {
    const decision = decide({
        rules,
        state,
        team,
        command: command(state, team, body),
        now,
    });
    if (!decision.ok) throw new Error(`Rejected: ${decision.reason}`);
    return decision.state;
}

function reason(state: GameState, team: TeamId, body: Body, now: number) {
    const decision = decide({
        rules,
        state,
        team,
        command: command(state, team, body),
        now,
    });
    return decision.ok ? "accepted" : decision.reason;
}

const radius = {
    type: "ask",
    question: { kind: "radius", center: CENTER, miles: 1 },
} as const;
const inside = {
    type: "answer",
    questionSeq: 1,
    answer: { type: "code", code: "inside" },
} as const;

function deepFreeze<T>(value: T): T {
    if (value && typeof value === "object") {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
    }
    return value;
}

const started = () => run(createGame(), "a", { type: "start" }, START);
const lockedEarly = () =>
    run(started(), "a", { type: "lock", stationId: STATION }, START + MINUTE);
const seeking = () => lockedEarly();

describe("round lifecycle", () => {
    it("starts with team a hiding in a lobby", () => {
        const game = createGame();
        expect(game.hidingTeam).toBe("a");
        expect(phaseAt(game, START)).toBe("lobby");
        expect(projectView(game, "a", START).role).toBe("hider");
        expect(projectView(game, "b", START).role).toBe("seeker");
    });

    it("only the hiding team can start the server countdown", () => {
        expect(reason(createGame(), "b", { type: "start" }, START)).toBe(
            "wrong-role",
        );
        const game = started();
        expect(game.round).toEqual({
            stage: "active",
            startedAt: START,
            deadline: DEADLINE,
            exchanges: [],
        });
        expect(reason(game, "a", { type: "start" }, START + 1)).toBe(
            "wrong-phase",
        );
    });

    it("plays every question kind, finishes, and swaps on the same teams", () => {
        let game = seeking();
        const asks: Array<[Body, Body]> = [
            [radius, inside],
            [
                {
                    type: "ask",
                    question: {
                        kind: "thermometer",
                        from: CENTER,
                        to: { lat: 39.74, lng: -105.02 },
                    },
                },
                {
                    type: "answer",
                    questionSeq: 2,
                    answer: { type: "code", code: "colder" },
                },
            ],
            [
                {
                    type: "ask",
                    question: {
                        kind: "matching",
                        at: CENTER,
                        subject: { type: "route", routeId: "W" },
                    },
                },
                {
                    type: "answer",
                    questionSeq: 3,
                    answer: { type: "code", code: "same" },
                },
            ],
            [
                {
                    type: "ask",
                    question: {
                        kind: "measuring",
                        at: CENTER,
                        subject: { type: "nearest-eligible-stop" },
                    },
                },
                {
                    type: "answer",
                    questionSeq: 4,
                    answer: { type: "code", code: "closer", note: "Barely" },
                },
            ],
            [
                {
                    type: "ask",
                    question: {
                        kind: "tentacles",
                        center: CENTER,
                        miles: 1,
                        choices: [
                            { name: "Museum A", lat: 39.73, lng: -104.98 },
                            { name: "Museum B", lat: 39.74, lng: -104.99 },
                        ],
                    },
                },
                {
                    type: "answer",
                    questionSeq: 5,
                    answer: { type: "choice", index: 1 },
                },
            ],
            [
                {
                    type: "ask",
                    question: { kind: "manual", text: "Photo of the sky?" },
                },
                {
                    type: "answer",
                    questionSeq: 6,
                    answer: { type: "unable", note: "Sent by text instead" },
                },
            ],
        ];
        let now = DEADLINE;
        for (const [ask, answer] of asks) {
            game = run(game, "b", { ...ask, by: "Sam" }, (now += MINUTE));
            game = run(game, "a", { ...answer, by: "Ana" }, (now += MINUTE));
        }
        const round = game.round;
        if (round.stage !== "active") throw new Error("expected active");
        expect(round.exchanges.map((exchange) => exchange.seq)).toEqual([
            1, 2, 3, 4, 5, 6,
        ]);
        expect(round.exchanges[0]).toEqual({
            seq: 1,
            question: radius.question,
            askedAt: DEADLINE + MINUTE,
            askedBy: "Sam",
            reply: {
                answer: inside.answer,
                answeredAt: DEADLINE + 2 * MINUTE,
                answeredBy: "Ana",
            },
        });

        const finishedAt = (now += MINUTE);
        game = run(game, "b", { type: "finish" }, finishedAt);
        expect(phaseAt(game, finishedAt)).toBe("finished");
        game = run(game, "a", { type: "swap" }, finishedAt + MINUTE);

        expect(game.roundNumber).toBe(2);
        expect(game.hidingTeam).toBe("b");
        expect(game.round).toEqual({ stage: "lobby" });
        expect(game.history).toEqual([
            {
                roundNumber: 1,
                hidingTeam: "a",
                startedAt: START,
                deadline: DEADLINE,
                seekingStartedAt: DEADLINE,
                finishedAt,
                exchanges: round.exchanges,
            },
        ]);
        expect(projectView(game, "a", finishedAt).role).toBe("seeker");
        expect(projectView(game, "b", finishedAt).role).toBe("hider");

        expect(reason(game, "a", { type: "start" }, finishedAt + 1)).toBe(
            "wrong-role",
        );
        game = run(game, "b", { type: "start" }, finishedAt + 2 * MINUTE);
        expect(
            reason(game, "a", { type: "lock", stationId: STATION }, finishedAt),
        ).toBe("wrong-role");
        game = run(
            game,
            "b",
            { type: "lock", stationId: OTHER_STATION },
            finishedAt + 3 * MINUTE,
        );
        expect(
            game.round.stage === "active" && game.round.lock?.stationId,
        ).toBe(OTHER_STATION);
    });

    it("does not answer a question by itself", () => {
        const game = run(seeking(), "b", radius, DEADLINE + 10 * MINUTE);
        expect(game.round.stage === "active" && game.round.exchanges).toEqual([
            {
                seq: 1,
                question: radius.question,
                askedAt: DEADLINE + 10 * MINUTE,
            },
        ]);
        expect(phaseAt(game, DEADLINE + 1000 * MINUTE)).toBe("seeking");
    });

    it("swap requires a finished round", () => {
        expect(reason(createGame(), "a", { type: "swap" }, START)).toBe(
            "wrong-phase",
        );
        expect(reason(seeking(), "b", { type: "swap" }, DEADLINE)).toBe(
            "wrong-phase",
        );
    });
});

describe("hiding and locking", () => {
    it("seeking needs both the deadline and a lock", () => {
        const early = lockedEarly();
        expect(phaseAt(early, DEADLINE - 1)).toBe("hiding");
        expect(phaseAt(early, DEADLINE)).toBe("seeking");

        const unlocked = started();
        expect(phaseAt(unlocked, DEADLINE + 60 * MINUTE)).toBe("hiding");
        expect(reason(unlocked, "b", radius, DEADLINE + MINUTE)).toBe(
            "wrong-phase",
        );
        expect(reason(unlocked, "b", { type: "finish" }, DEADLINE)).toBe(
            "wrong-phase",
        );
    });

    it("accepts a late lock and starts seeking at that moment", () => {
        const lateAt = DEADLINE + 7 * MINUTE;
        const before = started();
        const game = run(
            before,
            "a",
            { type: "lock", stationId: STATION },
            lateAt,
        );
        expect(phaseAt(game, lateAt)).toBe("seeking");
        expect(game.publicRevision).toBe(game.revision);
        const view = projectView(game, "b", lateAt);
        expect(view.revision).toBeGreaterThan(visibleRevision(before, "b"));
        expect(view.seekingStartedAt).toBe(lateAt);
        expect(reason(game, "b", radius, lateAt)).toBe("accepted");
    });

    it("keeps the first lock immutable and checks eligibility", () => {
        const game = lockedEarly();
        expect(
            reason(
                game,
                "a",
                { type: "lock", stationId: OTHER_STATION },
                START,
            ),
        ).toBe("already-locked");
        expect(
            reason(game, "a", { type: "lock", stationId: STATION }, START),
        ).toBe("already-locked");
        expect(
            reason(started(), "a", { type: "lock", stationId: "99999" }, START),
        ).toBe("ineligible-stop");
        expect(
            reason(
                createGame(),
                "a",
                { type: "lock", stationId: STATION },
                START,
            ),
        ).toBe("wrong-phase");
    });

    it("rejects a lock after the round finished", () => {
        const finished = run(seeking(), "a", { type: "finish" }, DEADLINE);
        expect(
            reason(
                finished,
                "a",
                { type: "lock", stationId: STATION },
                DEADLINE,
            ),
        ).toBe("wrong-phase");
    });

    it("uses only server time, whatever the phone clocks say", () => {
        const game = seeking();
        expect(reason(game, "b", radius, DEADLINE - 1)).toBe("wrong-phase");
        expect(reason(game, "b", radius, DEADLINE)).toBe("accepted");
        expect(
            commandSchema.safeParse({
                ...command(game, "b", radius),
                sentAt: DEADLINE + 99 * MINUTE,
            }).success,
        ).toBe(false);
        const view = projectView(game, "b", DEADLINE - 5000);
        expect(view.serverNow).toBe(DEADLINE - 5000);
        expect(view.deadline).toBe(DEADLINE);
        expect(view.phase).toBe("hiding");
    });

    it("refuses an invalid server clock or hiding duration", () => {
        expect(() =>
            decide({
                rules,
                state: createGame(),
                team: "a",
                command: command(createGame(), "a", { type: "start" }),
                now: Number.NaN,
            }),
        ).toThrow(RangeError);
        expect(() =>
            decide({
                rules: { ...rules, hidingMinutes: 0 },
                state: createGame(),
                team: "a",
                command: command(createGame(), "a", { type: "start" }),
                now: START,
            }),
        ).toThrow(RangeError);
    });
});

describe("roles and questions", () => {
    it("enforces which team may do what", () => {
        const game = seeking();
        expect(reason(game, "a", radius, DEADLINE)).toBe("wrong-role");
        expect(reason(game, "b", inside, DEADLINE)).toBe("wrong-role");
        expect(
            reason(game, "b", { type: "lock", stationId: STATION }, DEADLINE),
        ).toBe("wrong-role");
        expect(reason(game, "a", { type: "finish" }, DEADLINE)).toBe(
            "accepted",
        );
        expect(reason(game, "b", { type: "finish" }, DEADLINE)).toBe(
            "accepted",
        );
    });

    it("allows one pending question at a time", () => {
        const game = run(seeking(), "b", radius, DEADLINE);
        expect(reason(game, "b", radius, DEADLINE + 1)).toBe(
            "question-pending",
        );
        const answered = run(game, "a", inside, DEADLINE + 2);
        expect(reason(answered, "b", radius, DEADLINE + 3)).toBe("accepted");
    });

    it("rejects an answer that does not fit the pending question", () => {
        const game = run(seeking(), "b", radius, DEADLINE);
        expect(
            reason(
                game,
                "a",
                {
                    type: "answer",
                    questionSeq: 1,
                    answer: { type: "code", code: "hotter" },
                },
                DEADLINE,
            ),
        ).toBe("incompatible-answer");
        expect(reason(game, "a", { ...inside, questionSeq: 2 }, DEADLINE)).toBe(
            "not-pending-question",
        );
        expect(reason(seeking(), "a", inside, DEADLINE)).toBe(
            "not-pending-question",
        );
    });

    it("a repeated answer cannot overwrite the first one", () => {
        let game = run(seeking(), "b", radius, DEADLINE);
        game = run(game, "a", inside, DEADLINE + 1);
        const repeat = {
            ...inside,
            answer: { type: "code", code: "outside" },
        } as const;
        expect(reason(game, "a", repeat, DEADLINE + 2)).toBe(
            "not-pending-question",
        );
    });
});

describe("concurrency and retries", () => {
    it("rejects stale teammate commands without touching state", () => {
        const before = deepFreeze(started());
        const staleLock = command(before, "a", {
            type: "lock",
            stationId: STATION,
        });
        const after = run(
            before,
            "a",
            { type: "lock", stationId: OTHER_STATION },
            START + 1,
        );
        const decision = decide({
            rules,
            state: after,
            team: "a",
            command: staleLock,
            now: START + 2,
        });
        expect(decision).toEqual({ ok: false, reason: "stale-revision" });
    });

    it("gives simultaneous commands on one revision exactly one winner", () => {
        const base = deepFreeze(run(seeking(), "b", radius, DEADLINE));
        const yes = command(base, "a", inside);
        const no = command(base, "a", {
            ...inside,
            answer: { type: "code", code: "outside" },
        });
        const first = decide({
            rules,
            state: base,
            team: "a",
            command: yes,
            now: DEADLINE + 1,
        });
        if (!first.ok) throw new Error(first.reason);
        expect(
            decide({
                rules,
                state: first.state,
                team: "a",
                command: no,
                now: DEADLINE + 1,
            }),
        ).toEqual({ ok: false, reason: "stale-revision" });

        const twoAsks = deepFreeze(run(seeking(), "b", radius, DEADLINE));
        const answered = run(twoAsks, "a", inside, DEADLINE + 1);
        const askOne = command(answered, "b", radius);
        const askTwo = command(answered, "b", {
            type: "ask",
            question: { kind: "manual", text: "Inside a building?" },
        });
        const winner = decide({
            rules,
            state: answered,
            team: "b",
            command: askTwo,
            now: DEADLINE + 2,
        });
        if (!winner.ok) throw new Error(winner.reason);
        expect(
            decide({
                rules,
                state: winner.state,
                team: "b",
                command: askOne,
                now: DEADLINE + 2,
            }),
        ).toEqual({ ok: false, reason: "stale-revision" });
    });

    it("recognises a retried command before checking its revision", () => {
        const base = run(seeking(), "b", radius, DEADLINE);
        const answer = command(base, "a", inside);
        const first = decide({
            rules,
            state: base,
            team: "a",
            command: answer,
            now: DEADLINE + 1,
        });
        if (!first.ok) throw new Error(first.reason);
        expect(first.receipt.commandId).toBe(answer.id);
        expect(first.receipt.revision).toBe(first.state.revision);

        const retry = commandSchema.parse(JSON.parse(JSON.stringify(answer)));
        expect(checkDuplicate(first.receipt, "a", retry)).toBe("duplicate");
        expect(
            decide({
                rules,
                state: first.state,
                team: "a",
                command: retry,
                now: DEADLINE + 2,
            }),
        ).toEqual({ ok: false, reason: "stale-revision" });

        const reordered = commandSchema.parse({
            answer: { code: "inside", type: "code" },
            questionSeq: 1,
            type: "answer",
            expectedRevision: answer.expectedRevision,
            id: answer.id,
        });
        expect(checkDuplicate(first.receipt, "a", reordered)).toBe("duplicate");
        expect(checkDuplicate(first.receipt, "b", retry)).toBe("conflict");
        expect(
            checkDuplicate(
                first.receipt,
                "a",
                commandSchema.parse({
                    ...retry,
                    answer: { type: "code", code: "outside" },
                }),
            ),
        ).toBe("conflict");
        expect(checkDuplicate(undefined, "a", retry)).toBe("new");
    });
});

describe("privacy", () => {
    const leaks = (value: unknown) =>
        JSON.stringify(value).includes(STATION) ||
        JSON.stringify(value).includes("stationId") ||
        JSON.stringify(value).includes("lock");

    it("hides an early lock and its timing from seekers until the deadline", () => {
        const before = started();
        const game = lockedEarly();
        expect(visibleRevision(game, "b")).toBe(visibleRevision(before, "b"));
        expect(visibleRevision(game, "a")).toBeGreaterThan(
            visibleRevision(before, "a"),
        );

        const during = projectView(game, "b", DEADLINE - 1);
        expect(during).toEqual(projectView(before, "b", DEADLINE - 1));
        expect(leaks(during)).toBe(false);
        seekerViewSchema.parse(during);

        const after = projectView(game, "b", DEADLINE);
        expect(after.phase).toBe("seeking");
        expect(after.seekingStartedAt).toBe(DEADLINE);
        expect(leaks(after)).toBe(false);
        expect(reason(game, "b", radius, DEADLINE)).toBe("accepted");
    });

    it("shares the lock only with the current hiders", () => {
        const game = lockedEarly();
        const hider = teamViewSchema.parse(projectView(game, "a", START));
        expect(hider.role === "hider" && hider.lock).toEqual({
            stationId: STATION,
            lockedAt: START + MINUTE,
        });
        expect(
            seekerViewSchema.safeParse({
                ...projectView(game, "b", DEADLINE),
                lock: { stationId: STATION, lockedAt: START },
            }).success,
        ).toBe(false);
    });

    it("keeps the station from everyone after finishing and swapping", () => {
        let game = run(seeking(), "b", radius, DEADLINE);
        game = run(game, "a", inside, DEADLINE + 1);
        game = run(game, "b", { type: "finish" }, DEADLINE + 2);
        expect(leaks(projectView(game, "b", DEADLINE + 2))).toBe(false);
        expect(projectView(game, "a", DEADLINE + 2)).toMatchObject({
            role: "hider",
            lock: { stationId: STATION },
        });

        game = run(game, "b", { type: "swap" }, DEADLINE + 3);
        for (const team of ["a", "b"] as const) {
            const view = teamViewSchema.parse(
                projectView(game, team, DEADLINE + 3),
            );
            expect(leaks(view)).toBe(false);
        }
        expect(leaks(game)).toBe(false);
        expect(visibleRevision(game, "a")).toBe(visibleRevision(game, "b"));
    });
});

describe("recovery", () => {
    it("restores a stored snapshot and continues identically", () => {
        const game = run(seeking(), "b", radius, DEADLINE);
        const restored = gameStateSchema.parse(
            JSON.parse(JSON.stringify(game)),
        );
        expect(restored).toEqual(game);
        expect(projectView(restored, "a", DEADLINE)).toEqual(
            projectView(game, "a", DEADLINE),
        );
        const answer = command(game, "a", inside);
        expect(
            decide({
                rules,
                state: restored,
                team: "a",
                command: answer,
                now: DEADLINE + 1,
            }),
        ).toEqual(
            decide({
                rules,
                state: game,
                team: "a",
                command: answer,
                now: DEADLINE + 1,
            }),
        );
    });

    it("rejects corrupted or leaky stored snapshots", () => {
        const game = lockedEarly();
        for (const corrupt of [
            { ...game, publicRevision: game.revision + 1 },
            { ...game, hidingTeam: "c" },
            { ...game, round: { stage: "finished" } },
            { ...game, round: { ...game.round, draft: true } },
            {
                ...game,
                history: [
                    {
                        roundNumber: 1,
                        hidingTeam: "a",
                        startedAt: START,
                        deadline: DEADLINE,
                        seekingStartedAt: DEADLINE,
                        finishedAt: DEADLINE,
                        exchanges: [],
                        stationId: STATION,
                    },
                ],
            },
        ]) {
            expect(gameStateSchema.safeParse(corrupt).success).toBe(false);
        }
    });

    it("every projected view satisfies the wire schema", () => {
        const states = [
            createGame(),
            started(),
            lockedEarly(),
            run(seeking(), "b", radius, DEADLINE),
        ];
        for (const state of states) {
            for (const team of ["a", "b"] as const) {
                for (const now of [START, DEADLINE - 1, DEADLINE]) {
                    teamViewSchema.parse(projectView(state, team, now));
                }
            }
        }
    });
});

describe("catalog outcomes", () => {
    const ask = {
        ...radius,
        question: { ...radius.question, catalogId: "radar-1" },
    } as const;
    const asked = () => run(seeking(), "b", ask, DEADLINE);
    const resolve = (type: "veto" | "remove" | "randomize") =>
        run(asked(), "a", { ...inside, answer: { type } }, DEADLINE + 1000);
    it.each(["veto", "remove", "randomize"] as const)(
        "checks the %s deadline on the server and excludes rest time",
        (type) => {
            const card = { ...inside, answer: { type } };
            const rest = run(
                asked(),
                "a",
                { type: "pause" },
                DEADLINE + MINUTE,
            );
            const resumed = run(
                rest,
                "b",
                { type: "resume" },
                DEADLINE + 4 * MINUTE,
            );
            const due = DEADLINE + 8 * MINUTE;
            expect(reason(resumed, "a", card, due)).toBe("accepted");
            expect(reason(resumed, "a", card, due + 1)).toBe("card-expired");
            expect(reason(resumed, "a", inside, due + 1)).toBe("accepted");
        },
    );
    it("charges the same catalog question again after veto, but honors removal for the round", () => {
        const vetoed = resolve("veto");
        const again = run(vetoed, "b", ask, DEADLINE + 2000);
        expect(
            projectView(again, "a", DEADLINE + 2000).exchanges.map(
                (x) => x.question.catalogId,
            ),
        ).toEqual(["radar-1", "radar-1"]);
        expect(reason(resolve("remove"), "b", ask, DEADLINE + 2000)).toBe(
            "unavailable-question",
        );
    });
    it("requires a different, unused same-family replacement and persists it for both teams", () => {
        const state = resolve("randomize");
        const id = projectView(state, "b", DEADLINE + 2000).exchanges[0].reply
            ?.replacementId;
        expect(id).toMatch(/^radar-/);
        expect(id).not.toBe("radar-1");
        expect(
            projectView(gameStateSchema.parse(state), "a", DEADLINE + 2000)
                .exchanges[0].reply?.replacementId,
        ).toBe(id);
        expect(reason(state, "b", ask, DEADLINE + 2000)).toBe(
            "unavailable-question",
        );
        expect(reason(state, "b", radius, DEADLINE + 2000)).toBe(
            "unavailable-question",
        );
        const move = { type: "move", minutes: 10 } as const;
        expect(reason(state, "a", move, DEADLINE + 2000)).toBe(
            "replacement-pending",
        );
        const replacement = run(
            state,
            "b",
            {
                type: "ask",
                question:
                    id === "radar-100"
                        ? {
                              kind: "manual",
                              catalogId: id,
                              text: "Are you within 100 mi?",
                          }
                        : {
                              ...radius.question,
                              catalogId: id,
                              miles:
                                  id === "radar-choose"
                                      ? 2
                                      : Number(id?.slice("radar-".length)),
                          },
            },
            DEADLINE + 3000,
        );
        expect(reason(replacement, "a", move, DEADLINE + 4000)).toBe(
            "question-pending",
        );
        const answered = run(
            replacement,
            "a",
            { ...inside, questionSeq: 2, answer: { type: "veto" } },
            DEADLINE + 5000,
        );
        expect(reason(answered, "a", move, DEADLINE + 6000)).toBe("accepted");
    });
    it("rejects invented, mismatched and ineligible identities and illegal nulls", () => {
        for (const catalogId of [
            "fake",
            "radar-3",
            "photo-sky",
            "thermometer-10",
            "match-admin-3",
        ]) {
            expect(
                reason(
                    seeking(),
                    "b",
                    { ...ask, question: { ...ask.question, catalogId } },
                    DEADLINE,
                ),
            ).toBe("unavailable-question");
        }
        expect(
            reason(
                asked(),
                "a",
                { ...inside, answer: { type: "null" } },
                DEADLINE + 1000,
            ),
        ).toBe("incompatible-answer");
        const empty = run(
            seeking(),
            "b",
            {
                type: "ask",
                question: {
                    kind: "manual",
                    catalogId: "measure-coast",
                    text: "Nearest coastline?",
                },
            },
            DEADLINE,
        );
        expect(
            reason(
                empty,
                "a",
                { ...inside, answer: { type: "null" } },
                DEADLINE + 1000,
            ),
        ).toBe("accepted");
    });
});
