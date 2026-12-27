import { describe, expect, it } from "vitest";

import { roundClock } from "@/live/play/clock";
import {
    type Command,
    commandSchema,
    type ExchangeRecord,
    type Question,
    type TeamId,
    teamViewSchema,
} from "@/live/protocol";
import {
    createGame,
    decide,
    type GameState,
    gameStateSchema,
    projectView,
    type RoundRules,
    visibleRevision,
} from "@/live/round";
import {
    bestRuns,
    isLate,
    replyTimeLeft,
    type ScoredRound,
    scoredRound,
    scoreOf,
} from "@/live/scoring";

const MIN = 60_000;
const START = Date.UTC(2026, 11, 26, 19);
const SEEK = START + 30 * MIN;
const STATION = "34510";
const rules: RoundRules = {
    hidingMinutes: 30,
    eligibleStopIds: new Set([STATION]),
};
const ordinary: Question = {
    kind: "radius",
    center: { lat: 39.75, lng: -105 },
    miles: 1,
};
const photo: Question = {
    kind: "manual",
    text: "Show the sky.",
    requestPhoto: true,
};
const text: Question = { kind: "manual", text: "What do you hear?" };

type Without<T> = T extends unknown
    ? Omit<T, "id" | "expectedRevision">
    : never;
type Body = Without<Command>;

function attempt(state: GameState, team: TeamId, body: Body, now: number) {
    return decide({
        rules,
        state,
        team,
        command: commandSchema.parse({
            ...body,
            id: crypto.randomUUID(),
            expectedRevision: visibleRevision(state, team),
        }),
        now,
    });
}

function play(
    state: GameState,
    ...steps: [team: TeamId, body: Body, now: number][]
): GameState {
    return steps.reduce((current, [team, body, now]) => {
        const decision = attempt(current, team, body, now);
        if (!decision.ok) throw new Error(`${body.type}: ${decision.reason}`);
        return gameStateSchema.parse(
            JSON.parse(JSON.stringify(decision.state)),
        );
    }, state);
}

function reason(state: GameState, team: TeamId, body: Body, now: number) {
    const decision = attempt(state, team, body, now);
    return decision.ok ? "accepted" : decision.reason;
}

const at = (minutes: number) => SEEK + minutes * MIN;
const ask = (question: Question): Body => ({ type: "ask", question });
const reply = (questionSeq: number): Body => ({
    type: "answer",
    questionSeq,
    answer: { type: "unable" },
});
const minutes = (value: number, roundNumber = 1): Body => ({
    type: "adjust",
    roundNumber,
    amount: { unit: "minutes", value },
    reason: "Time card",
});
const percent = (value: number): Body => ({
    type: "adjust",
    roundNumber: 1,
    amount: { unit: "percent", value },
    reason: "Percent card",
});

const seeking = () =>
    play(
        createGame(),
        ["a", { type: "start" }, START],
        ["a", { type: "lock", stationId: STATION }, START + MIN],
    );

function score(state: GameState, now: number) {
    const round = scoredRound(projectView(state, "b", now));
    if (!round) throw new Error("No round is being scored");
    const { raw, rest, overdue, active, final } = scoreOf(round, now);
    return [raw, rest, overdue, active, final].map((ms) => ms / MIN);
}

describe("reply deadlines", () => {
    const asked = (question: Question, answered?: number): ExchangeRecord => ({
        seq: 1,
        question,
        askedAt: at(0),
        ...(answered !== undefined && {
            reply: {
                answer: { type: "unable" },
                answeredAt: at(answered),
            },
        }),
    });

    it.each([
        ["an ordinary question", ordinary, 5],
        ["a text question", text, 5],
        ["a photo request", photo, 10],
    ])("gives %s its whole window", (_, question, limit) => {
        const exchange = asked(question);
        expect(replyTimeLeft(exchange, at(0))).toBe(limit * MIN);
        expect(isLate(exchange, at(limit))).toBe(false);
        expect(isLate(exchange, at(limit) + 1)).toBe(true);
        expect(replyTimeLeft(exchange, at(limit + 3))).toBe(0);
    });

    it("judges an answered question by its answer time, not the current time", () => {
        expect(isLate(asked(ordinary, 5), at(90))).toBe(false);
        expect(isLate(asked(ordinary, 6), at(0))).toBe(true);
    });

    it("holds the window open during a pause", () => {
        const open = [{ startedAt: at(3) }];
        expect(isLate(asked(ordinary), at(60), open)).toBe(false);
        expect(replyTimeLeft(asked(ordinary), at(60), open)).toBe(2 * MIN);

        const ended = [{ startedAt: at(3), endedAt: at(23) }];
        expect(isLate(asked(ordinary), at(25), ended)).toBe(false);
        expect(isLate(asked(ordinary), at(25) + 1, ended)).toBe(true);
    });

    it("counts overlapping pauses once and ignores ones before the question", () => {
        const pauses = [
            { startedAt: at(2), endedAt: at(4) },
            { startedAt: at(-9), endedAt: at(-1) },
            { startedAt: at(1), endedAt: at(3) },
        ];
        expect(isLate(asked(ordinary), at(8), pauses)).toBe(false);
        expect(isLate(asked(ordinary), at(8) + 1, pauses)).toBe(true);
    });

    it("cannot be rescued by a pause that starts after the deadline", () => {
        const pauses = [{ startedAt: at(6) }];
        expect(isLate(asked(ordinary), at(7), pauses)).toBe(true);
    });
});

describe("score clock", () => {
    it("leaves an undisturbed round at its raw time", () => {
        expect(score(seeking(), at(12))).toEqual([12, 0, 0, 12, 12]);
    });

    it("takes out only the overdue part of a late answer", () => {
        const game = play(
            seeking(),
            ["b", ask(ordinary), at(10)],
            ["a", reply(1), at(18)],
            ["b", ask(photo), at(20)],
            ["a", reply(2), at(29)],
        );
        expect(score(game, at(40))).toEqual([40, 0, 3, 37, 37]);
    });

    it("stops while an answer is overdue, including at the catch", () => {
        const game = play(seeking(), ["b", ask(ordinary), at(10)]);
        expect(score(game, at(15))).toEqual([15, 0, 0, 15, 15]);
        expect(score(game, at(22))).toEqual([22, 0, 7, 15, 15]);
        const caught = play(game, ["b", { type: "finish" }, at(22)]);
        expect(score(caught, at(500))).toEqual([22, 0, 7, 15, 15]);
        const past = play(caught, ["a", { type: "swap" }, at(30)]).history[0];
        expect(scoreOf(past, at(900)).final).toBe(15 * MIN);
    });

    it("never takes out the same minute for a rest and a late answer", () => {
        const game = play(
            seeking(),
            ["b", ask(ordinary), at(10)],
            ["a", { type: "pause" }, at(17)],
            ["b", { type: "resume" }, at(27)],
            ["a", reply(1), at(30)],
        );
        expect(score(game, at(40))).toEqual([40, 10, 5, 25, 25]);
    });

    it("ignores the part of a stoppage outside seeking", () => {
        const round: ScoredRound = {
            seekingStartedAt: at(0),
            finishedAt: at(20),
            exchanges: [],
            pauses: [
                { startedAt: at(-5), endedAt: at(5) },
                { startedAt: at(18) },
            ],
        };
        expect(scoreOf(round, at(99)).active).toBe(13 * MIN);
    });

    it("shows the counted time and says why it stopped", () => {
        let game = play(seeking(), ["b", ask(ordinary), at(1)]);
        const clock = (now: number) =>
            roundClock(projectView(game, "a", now), now, 30);
        expect(clock(at(2))).toMatchObject({
            label: "Seeking for",
            value: "2:00",
        });
        expect(clock(at(9))).toEqual({
            label: "Answer overdue",
            value: "6:00",
            late: true,
        });
        game = play(game, ["b", { type: "pause" }, at(9)]);
        expect(clock(at(60))).toMatchObject({ label: "Paused", value: "6:00" });
        game = play(game, ["a", { type: "finish" }, at(61)]);
        expect(clock(at(99))).toMatchObject({
            label: "Final time",
            value: "6:00",
        });
    });
});

describe("pausing", () => {
    it("blocks questions and answers for both teams until someone resumes", () => {
        const idle = play(seeking(), ["b", { type: "pause" }, at(1)]);
        expect(reason(idle, "b", ask(ordinary), at(2))).toBe("paused");
        expect(reason(idle, "a", { type: "pause" }, at(2))).toBe("paused");
        const waiting = play(
            idle,
            ["a", { type: "resume" }, at(2)],
            ["b", ask(ordinary), at(3)],
            ["a", { type: "pause" }, at(4)],
        );
        expect(reason(waiting, "a", reply(1), at(5))).toBe("paused");
        const resumed = play(waiting, ["b", { type: "resume" }, at(6)]);
        expect(reason(resumed, "a", reply(1), at(7))).toBe("accepted");
        expect(reason(resumed, "a", { type: "resume" }, at(7))).toBe(
            "not-paused",
        );
        for (const team of ["a", "b"] as const) {
            expect(projectView(resumed, team, at(7)).pauses).toEqual([
                { startedAt: at(1), endedAt: at(2) },
                { startedAt: at(4), endedAt: at(6) },
            ]);
        }
    });

    it("works only while seeking", () => {
        const hiding = play(createGame(), ["a", { type: "start" }, START]);
        const over = play(seeking(), ["a", { type: "finish" }, at(1)]);
        for (const [game, now] of [
            [createGame(), START],
            [hiding, START + 1],
            [over, at(2)],
        ] as const) {
            expect(reason(game, "a", { type: "pause" }, now)).toBe(
                "wrong-phase",
            );
        }
    });

    it("lets a catch end the round and closes the open pause", () => {
        const game = play(
            seeking(),
            ["a", { type: "pause" }, at(10)],
            ["b", { type: "finish" }, at(25)],
            ["a", { type: "swap" }, at(26)],
        );
        expect(game.history[0].pauses).toEqual([
            { startedAt: at(10), endedAt: at(25) },
        ]);
        expect(scoreOf(game.history[0], at(26)).final).toBe(10 * MIN);
    });
});

describe("bonuses and penalties", () => {
    it("adds percentages of the active time without compounding", () => {
        const game = play(
            seeking(),
            ["b", ask(ordinary), at(0)],
            ["a", reply(1), at(15)],
            ["a", { type: "pause" }, at(20)],
            ["a", { type: "resume" }, at(30)],
            ["b", { type: "finish" }, at(120)],
            ["a", minutes(12), at(121)],
            ["a", percent(10), at(121)],
            ["a", percent(25), at(121)],
            ["b", minutes(-7), at(122)],
        );
        expect(score(game, at(130))).toEqual([120, 10, 10, 100, 140]);
    });

    it("keeps an undone entry on the record without counting it", () => {
        const game = play(
            seeking(),
            ["b", { type: "finish" }, at(20)],
            ["a", { ...minutes(50), by: "Ana" }, at(21)],
            [
                "b",
                { type: "revoke-adjustment", roundNumber: 1, seq: 1 },
                at(22),
            ],
            ["a", minutes(5), at(23)],
        );
        expect(score(game, at(24))).toEqual([20, 0, 0, 20, 25]);
        expect(projectView(game, "a", at(24)).adjustments).toEqual([
            {
                seq: 1,
                amount: { unit: "minutes", value: 50 },
                reason: "Time card",
                team: "a",
                by: "Ana",
                at: at(21),
                revoked: { team: "b", at: at(22) },
            },
            {
                seq: 2,
                amount: { unit: "minutes", value: 5 },
                reason: "Time card",
                team: "a",
                at: at(23),
            },
        ]);
        const undo: Body = {
            type: "revoke-adjustment",
            roundNumber: 1,
            seq: 1,
        };
        expect(reason(game, "a", undo, at(25))).toBe("unknown-adjustment");
    });

    it("never scores a run below zero", () => {
        const game = play(seeking(), ["a", minutes(-60), at(10)]);
        expect(score(game, at(10))[4]).toBe(0);
    });

    it("corrects a past round without touching the current one", () => {
        const next = play(
            seeking(),
            ["b", { type: "finish" }, at(20)],
            ["b", { type: "swap" }, at(21)],
            ["b", minutes(4, 1), at(22)],
        );
        expect(next.history[0].adjustments).toMatchObject([
            { team: "b", amount: { value: 4 } },
        ]);
        expect(next.round).toEqual({ stage: "lobby" });
        expect(reason(next, "a", minutes(4, 2), at(23))).toBe("wrong-phase");
        expect(reason(next, "a", minutes(4, 9), at(23))).toBe("unknown-round");
    });

    it("stops at the storage limit instead of saving an unreadable game", () => {
        let game = seeking();
        for (let i = 0; i < 100; i++)
            game = play(game, ["a", minutes(1), at(1)]);
        expect(reason(game, "a", minutes(1), at(1))).toBe("score-limit");
        for (let i = 0; i < 100; i++) {
            game = play(
                game,
                ["a", { type: "pause" }, at(2)],
                ["a", { type: "resume" }, at(2)],
            );
        }
        expect(reason(game, "a", { type: "pause" }, at(3))).toBe("score-limit");
    });

    it.each([
        { unit: "minutes", value: 0 },
        { unit: "minutes", value: 1.5 },
        { unit: "minutes", value: 601 },
        { unit: "percent", value: -10 },
        { unit: "percent", value: 101 },
    ])("rejects the amount %o", (amount) => {
        const command = {
            ...minutes(1),
            id: crypto.randomUUID(),
            expectedRevision: 0,
        };
        expect(commandSchema.safeParse(command).success).toBe(true);
        expect(commandSchema.safeParse({ ...command, amount }).success).toBe(
            false,
        );
    });
});

describe("best single run", () => {
    it("ranks each team's own runs by final time, not raw time or a total", () => {
        const round = (
            roundNumber: number,
            hidingTeam: TeamId,
            length: number,
            bonus?: number,
        ) => ({
            roundNumber,
            hidingTeam,
            startedAt: START,
            deadline: SEEK,
            seekingStartedAt: SEEK,
            finishedAt: at(length),
            exchanges: [],
            ...(bonus && {
                adjustments: [
                    {
                        seq: 1,
                        amount: { unit: "minutes" as const, value: bonus },
                        reason: "Card",
                        team: hidingTeam,
                        at: at(length),
                    },
                ],
            }),
        });
        const history = [
            round(1, "a", 50),
            round(2, "b", 30),
            round(3, "a", 40, 15),
        ];
        const view = projectView({ ...seeking(), history }, "a", at(500));
        expect(bestRuns(view)).toEqual({
            a: { roundNumber: 3, final: 55 * MIN },
            b: { roundNumber: 2, final: 30 * MIN },
        });
    });

    it("includes a caught round before the swap, but not one still running", () => {
        const game = seeking();
        expect(bestRuns(projectView(game, "a", at(9)))).toEqual({});
        const caught = play(game, ["b", { type: "finish" }, at(9)]);
        expect(bestRuns(projectView(caught, "b", at(99)))).toEqual({
            a: { roundNumber: 1, final: 9 * MIN },
        });
    });
});

describe("compatibility and privacy", () => {
    it("keeps unscored games free of the new fields, so older phones can read them", () => {
        const game = play(
            seeking(),
            ["b", ask(ordinary), at(1)],
            ["b", { type: "finish" }, at(20)],
        );
        const swapped = play(game, ["b", { type: "swap" }, at(21)]);
        for (const state of [game, swapped]) {
            expect(JSON.stringify(state)).not.toMatch(/pauses|adjustments/);
            expect(JSON.stringify(projectView(state, "a", at(22)))).not.toMatch(
                /pauses|adjustments/,
            );
        }
    });

    it("sends both teams the same score in a valid view", () => {
        const game = play(
            seeking(),
            ["a", { type: "pause" }, at(1)],
            ["b", minutes(3), at(2)],
        );
        const views = (["a", "b"] as const).map((team) =>
            teamViewSchema.parse(projectView(game, team, at(3))),
        );
        expect(views[0].pauses).toEqual(views[1].pauses);
        expect(views[0].adjustments).toEqual(views[1].adjustments);
        expect(JSON.stringify(views[1])).not.toContain(STATION);
    });

    it("refuses past-score edits while hiding, whether or not a stop is locked", () => {
        const base = play(
            seeking(),
            ["b", { type: "finish" }, at(20)],
            ["b", { type: "swap" }, at(21)],
            ["b", { type: "start" }, at(22)],
        );
        const locked = play(base, [
            "b",
            { type: "lock", stationId: STATION },
            at(23),
        ]);
        for (const state of [base, locked]) {
            for (const team of ["a", "b"] as const) {
                expect(reason(state, team, minutes(5, 1), at(24))).toBe(
                    "wrong-phase",
                );
            }
        }
        expect(projectView(locked, "a", at(24))).toEqual(
            projectView(base, "a", at(24)),
        );
        expect(reason(locked, "a", minutes(5, 1), at(52))).toBe("accepted");
    });
});
