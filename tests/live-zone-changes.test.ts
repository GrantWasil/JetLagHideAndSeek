import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createAnalysis } from "@/live/analysis";
import { createBoard, starterSetup } from "@/live/board";
import { initialPlan, reducePlan } from "@/live/play/draft";
import {
    currentExchanges,
    roundEvidence,
    zoneMiles,
} from "@/live/play/evidence";
import { noticeBetween } from "@/live/play/notices";
import { readIgnored, writeIgnored } from "@/live/play/useIgnored";
import {
    type Command,
    commandSchema,
    MAX_ZONE_CHANGES,
    openMove,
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
    resumeMove,
    type RoundRules,
} from "@/live/round";
import { scoredRound, scoreOf } from "@/live/scoring";
import { parseCatalog } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(readFileSync("public-live/live/denver-transit.json", "utf8")),
);
const created = createBoard(
    catalog,
    starterSetup(catalog, "small", "2026-12-26"),
);
if (!created.ok) throw new Error("No Small board");
const { board } = created;
const analysis = createAnalysis(board);
const FULL = board.setup.radiusMiles;
const stop = (name: string) => {
    const found = board.stops.find((item) => item.name === name);
    if (!found) throw new Error(`${name} missing`);
    return found;
};
const UNION = stop("Union Station");
const EVANS = stop("Evans Station");

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 26, 19);
const SEEKING = START + 30 * MINUTE;
const rules: RoundRules = {
    hidingMinutes: 30,
    radiusMiles: FULL,
    eligibleStopIds: new Set(board.stops.map(({ id }) => id)),
};

type Body<T = Command> = T extends unknown
    ? Omit<T, "id" | "expectedRevision">
    : never;

let counter = 0;
function attempt(state: GameState, team: TeamId, body: Body, now: number) {
    return decide({
        rules,
        state,
        team,
        now,
        command: commandSchema.parse({
            ...body,
            id: `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
            expectedRevision: projectView(state, team, now).revision,
        }),
    });
}

/** Saves and reloads the game after each step, as the server does. */
function run(state: GameState, team: TeamId, body: Body, now: number) {
    const decision = attempt(state, team, body, now);
    if (!decision.ok) throw new Error(`Rejected: ${decision.reason}`);
    for (const viewer of ["a", "b"] as const) {
        teamViewSchema.parse(
            JSON.parse(
                JSON.stringify(projectView(decision.state, viewer, now)),
            ),
        );
    }
    return gameStateSchema.parse(JSON.parse(JSON.stringify(decision.state)));
}

function reason(state: GameState, team: TeamId, body: Body, now: number) {
    const decision = attempt(state, team, body, now);
    return decision.ok ? "accepted" : decision.reason;
}

const lock = (stationId: string): Body => ({ type: "lock", stationId });
const resize = (radiusMiles: number): Body => ({
    type: "resize-zone",
    radiusMiles,
});
const radius = (miles: number): Question => ({
    kind: "radius",
    center: { lat: UNION.lat, lng: UNION.lng },
    miles,
});

function exchange(
    state: GameState,
    seq: number,
    question: Question,
    code: "inside" | "outside",
    now: number,
) {
    const asked = run(state, "b", { type: "ask", question }, now);
    return run(
        asked,
        "a",
        { type: "answer", questionSeq: seq, answer: { type: "code", code } },
        now + 1,
    );
}

const seeking = () =>
    run(
        run(createGame(), "a", { type: "start" }, START),
        "a",
        lock(UNION.id),
        START + MINUTE,
    );
const T = SEEKING + 10 * MINUTE;
const asked = () => exchange(seeking(), 1, radius(1), "inside", SEEKING);
const moving = () => run(asked(), "a", { type: "move", minutes: 10 }, T);
const moved = () => run(moving(), "a", lock(EVANS.id), T + 20 * MINUTE);

const possible = (state: GameState, now: number, ignored?: Set<number>) =>
    analysis.possibleIds(
        roundEvidence(projectView(state, "b", now), FULL, analysis, ignored)
            .confirmed,
    );

describe("moving to a new stop", () => {
    it("limits saved moves and size changes but still allows corrections at the limit", () => {
        const game = seeking();
        if (game.round.stage !== "active")
            throw new Error("Expected an active game");
        const changes = Array.from({ length: MAX_ZONE_CHANGES }, (_, i) => ({
            lastSeq: 0,
            changedAt: SEEKING + i,
            radiusMiles: FULL - (i + 1) / 1000,
        }));
        const moves = changes.map(({ lastSeq, changedAt: startedAt }) => ({
            startedAt,
            lastSeq,
            deadline: startedAt + MINUTE,
            endedAt: startedAt + MINUTE,
        }));
        const full = gameStateSchema.parse({
            ...game,
            round: { ...game.round, moves, zoneSizes: changes },
        });
        expect(reason(full, "a", { type: "move", minutes: 1 }, T)).toBe(
            "zone-limit",
        );
        expect(reason(full, "a", resize(0.01), T)).toBe("zone-limit");
        expect(
            projectView(run(full, "a", resize(FULL), T), "b", T).zoneSizes,
        ).toBeUndefined();
        const view = projectView(full, "b", T);
        expect(
            teamViewSchema.safeParse({ ...view, moves: [...moves, moves[0]] })
                .success,
        ).toBe(false);
        expect(
            teamViewSchema.safeParse({
                ...view,
                zoneSizes: [...changes, changes[0]],
            }).success,
        ).toBe(false);
    });
    it("keeps an early lock private, then resumes once at the deadline even if nobody polls", () => {
        const movingGame = moving();
        const due = T + 10 * MINUTE;
        const game = run(movingGame, "a", lock(EVANS.id), T + 1);
        expect(projectView(game, "b", due - 1)).toEqual(
            projectView(movingGame, "b", due - 1),
        );
        expect(projectView(game, "a", due - 1)).toMatchObject({
            lock: { stationId: EVANS.id },
        });
        expect(resumeMove(game, due - 1)).toBe(game);
        for (const body of [
            { type: "move", minutes: 1 },
            { type: "finish" },
            { type: "pause" },
            resize(0.125),
            {
                type: "adjust",
                roundNumber: 1,
                amount: { unit: "minutes", value: 1 },
                reason: "Extra",
            },
        ] as const)
            expect(reason(game, "a", body, due - 1)).toBe("moving");
        expect(
            reason(game, "b", { type: "ask", question: radius(1) }, due - 1),
        ).toBe("moving");
        const resumed = resumeMove(game, due + MINUTE);
        expect(resumeMove(resumed, due + 2 * MINUTE)).toBe(resumed);
        for (const team of ["a", "b"] as const) {
            const view = projectView(game, team, due + MINUTE);
            expect(view.revision).toBeGreaterThan(
                projectView(game, team, due - 1).revision,
            );
            expect(view.moves?.at(-1)?.endedAt).toBe(due);
            expect(scoreOf(scoredRound(view)!, due + MINUTE)).toMatchObject({
                active: T - SEEKING + MINUTE,
                rest: 10 * MINUTE,
            });
        }
        expect(projectView(resumed, "b", due)).not.toHaveProperty("lock");
        expect(
            reason(game, "b", { type: "ask", question: radius(1) }, due),
        ).toBe("accepted");
    });
    it("holds the score when the new stop is locked after the full card time", () => {
        const game = moving();
        const due = T + 10 * MINUTE;
        expect(reason(game, "a", lock(EVANS.id), due)).toBe("accepted");
        expect(reason(game, "b", { type: "pause" }, due)).toBe("moving");
        const caught = T + 21 * MINUTE;
        const stopped = run(moved(), "b", { type: "finish" }, caught);
        const swapped = run(stopped, "a", { type: "swap" }, caught + 1);
        for (const team of ["a", "b"] as const) {
            expect(
                scoreOf(scoredRound(projectView(game, team, due))!, due).active,
            ).toBe(T - SEEKING);
            const view = projectView(swapped, team, caught + 1000);
            expect(scoreOf(view.history[0], caught + 1000)).toMatchObject({
                active: T - SEEKING + MINUTE,
                rest: 20 * MINUTE,
            });
        }
    });
    it("prevents Move and Tiny Home during rest", () => {
        const rest = run(asked(), "a", { type: "pause" }, T);
        expect(reason(rest, "a", { type: "move", minutes: 10 }, T + 1)).toBe(
            "paused",
        );
        expect(reason(rest, "a", resize(0.125), T + 1)).toBe("paused");
    });

    it("blocks questions, catches and a second move until the hiders lock", () => {
        const game = moving();
        const ask: Body = { type: "ask", question: radius(2) };
        expect(reason(game, "b", ask, T + 1)).toBe("moving");
        expect(reason(game, "b", { type: "finish" }, T + 1)).toBe("moving");
        expect(reason(game, "a", { type: "finish" }, T + 1)).toBe("moving");
        expect(reason(game, "a", { type: "move", minutes: 10 }, T + 1)).toBe(
            "moving",
        );
        expect(reason(game, "a", resize(0.1), T + 1)).toBe("moving");
        expect(reason(moved(), "b", ask, T + 21 * MINUTE)).toBe("accepted");
    });

    it("only starts for hiders, in seeking, with no question waiting", () => {
        const move: Body = { type: "move", minutes: 10 };
        expect(reason(seeking(), "b", move, SEEKING)).toBe("wrong-role");
        expect(reason(seeking(), "a", move, SEEKING - 1)).toBe("wrong-phase");
        expect(reason(createGame(), "a", move, START)).toBe("wrong-phase");
        const waiting = run(
            seeking(),
            "b",
            { type: "ask", question: radius(1) },
            SEEKING,
        );
        expect(reason(waiting, "a", move, SEEKING + 1)).toBe(
            "question-pending",
        );
    });

    it("needs a different, eligible stop from the hiding team", () => {
        const game = moving();
        expect(reason(game, "a", lock(UNION.id), T + 1)).toBe("same-stop");
        expect(reason(game, "a", lock("99999"), T + 1)).toBe("ineligible-stop");
        expect(reason(game, "b", lock(EVANS.id), T + 1)).toBe("wrong-role");
        expect(reason(moved(), "a", lock(UNION.id), T + 21 * MINUTE)).toBe(
            "already-locked",
        );
    });

    it("tells seekers when, but never where", () => {
        for (const [state, now] of [
            [moving(), T],
            [moved(), T + 20 * MINUTE],
        ] as const) {
            const text = JSON.stringify(projectView(state, "b", now));
            expect(text).not.toContain(`"${UNION.id}"`);
            expect(text).not.toContain(`"${EVANS.id}"`);
            expect(text).not.toMatch(/stationId/i);
        }
        expect(projectView(moving(), "b", T).moves).toEqual([
            { startedAt: T, deadline: T + 10 * MINUTE, lastSeq: 1 },
        ]);
        const hider = projectView(moving(), "a", T);
        expect(hider).toMatchObject({ leftStationId: UNION.id });
        expect(hider).not.toHaveProperty("lock");
        const settled = projectView(moved(), "a", T + 20 * MINUTE);
        expect(settled).toMatchObject({ lock: { stationId: EVANS.id } });
        expect(settled).not.toHaveProperty("leftStationId");
    });

    it("keeps the first seeking time and records the move in history", () => {
        const end = T + 20 * MINUTE;
        const moves = [
            {
                startedAt: T,
                deadline: T + 10 * MINUTE,
                endedAt: end,
                lastSeq: 1,
            },
        ];
        expect(projectView(moving(), "b", T)).toMatchObject({
            phase: "seeking",
            seekingStartedAt: SEEKING,
        });
        expect(projectView(moved(), "b", end)).toMatchObject({
            seekingStartedAt: SEEKING,
            moves,
        });
        const found = run(moved(), "b", { type: "finish" }, end + MINUTE);
        expect(projectView(found, "a", end + MINUTE)).toMatchObject({
            seekingStartedAt: SEEKING,
            moves,
        });
        const swapped = run(found, "a", { type: "swap" }, end + 2 * MINUTE);
        expect(swapped.history[0]).toMatchObject({
            seekingStartedAt: SEEKING,
            moves,
        });
        expect(swapped.history[0].exchanges).toHaveLength(1);
        expect(JSON.stringify(swapped)).not.toMatch(/stationId/i);
        expect(swapped.round).toEqual({ stage: "lobby" });
    });

    it("keeps a late lock's seeking time through two moves", () => {
        const late = SEEKING + 7 * MINUTE;
        let game = run(createGame(), "a", { type: "start" }, START);
        game = run(game, "a", lock(UNION.id), late);
        game = run(game, "a", { type: "move", minutes: 10 }, T);
        const end = T + 10 * MINUTE;
        game = run(game, "a", lock(EVANS.id), end);
        game = run(game, "a", { type: "move", minutes: 20 }, end + 1);
        const secondEnd = end + 1 + 20 * MINUTE;
        game = run(game, "a", lock(UNION.id), secondEnd);
        const view = projectView(game, "b", secondEnd);
        expect(view.seekingStartedAt).toBe(late);
        expect(view.moves).toEqual([
            { startedAt: T, deadline: end, endedAt: end, lastSeq: 0 },
            {
                startedAt: end + 1,
                deadline: secondEnd,
                endedAt: secondEnd,
                lastSeq: 0,
            },
        ]);
        expect(scoreOf(scoredRound(view)!, secondEnd).active).toBe(
            T - late + 1,
        );
    });
});

describe("evidence after a move", () => {
    it("drops earlier answers from the map as soon as the move starts", () => {
        expect(possible(asked(), T).has(EVANS.id)).toBe(false);
        expect(possible(moving(), T).size).toBe(board.stops.length);
        const view = projectView(moved(), "b", T + 20 * MINUTE);
        expect(openMove(view)).toBeUndefined();
        expect(view.exchanges).toHaveLength(1);
        expect(currentExchanges(view)).toEqual([]);

        const now = T + 21 * MINUTE;
        const after = exchange(moved(), 2, radius(1), "outside", now);
        const ids = possible(after, now + 1);
        expect(ids.has(EVANS.id)).toBe(true);
        expect(ids.has(UNION.id)).toBe(false);
    });

    it("clears trials and the previewed answer, but keeps the draft", () => {
        const question = radius(2);
        let plan = initialPlan(board);
        plan = reducePlan(plan, { type: "save", question, outcome: "inside" });
        plan = reducePlan(plan, { type: "outcome", outcome: "outside" });
        const { draft } = plan;
        expect(reducePlan(plan, { type: "moved" })).toMatchObject({
            draft,
            outcome: null,
            trials: [],
            confirmedOnly: false,
        });
    });

    it("tells players about each stage once", () => {
        const before = projectView(asked(), "b", T);
        const during = projectView(moving(), "b", T);
        const after = projectView(moved(), "b", T + 20 * MINUTE);
        expect(noticeBetween(before, during)).toEqual({ kind: "moving" });
        expect(noticeBetween(during, during)).toBeNull();
        expect(noticeBetween(during, after)).toEqual({ kind: "moved" });
        expect(noticeBetween(before, after)).toEqual({ kind: "moved" });
        const small = run(moved(), "a", resize(0.125), T + 21 * MINUTE);
        expect(
            noticeBetween(after, projectView(small, "b", T + 21 * MINUTE)),
        ).toEqual({ kind: "zone" });
    });
});

describe("a smaller zone", () => {
    // Evans is this far from Union, so only a zone wider than 0.2 mi fits.
    const miles = analysisMiles() - 0.2;

    function analysisMiles() {
        const RAD = Math.PI / 180;
        const h =
            Math.sin(((EVANS.lat - UNION.lat) * RAD) / 2) ** 2 +
            Math.cos(UNION.lat * RAD) *
                Math.cos(EVANS.lat * RAD) *
                Math.sin(((EVANS.lng - UNION.lng) * RAD) / 2) ** 2;
        return 2 * 3958.7613 * Math.asin(Math.sqrt(h));
    }

    it("narrows only the questions asked after it", () => {
        const before = exchange(seeking(), 1, radius(miles), "inside", SEEKING);
        expect(possible(before, T).has(EVANS.id)).toBe(true);
        const small = run(before, "a", resize(0.125), T);
        expect(zoneMiles(projectView(small, "b", T), FULL)).toBe(0.125);
        expect(possible(small, T)).toEqual(possible(before, T));

        const later = exchange(small, 2, radius(miles), "inside", T + 1);
        expect(possible(later, T + 2).has(EVANS.id)).toBe(false);
    });

    it("keeps the full zone for a question that was already waiting", () => {
        let game = run(
            seeking(),
            "b",
            { type: "ask", question: radius(miles) },
            SEEKING,
        );
        game = run(game, "a", resize(0.125), SEEKING + 1);
        game = run(
            game,
            "a",
            {
                type: "answer",
                questionSeq: 1,
                answer: { type: "code", code: "inside" },
            },
            SEEKING + 2,
        );
        expect(possible(game, SEEKING + 2).has(EVANS.id)).toBe(true);
    });

    it("takes back a mistyped size and everything it ruled out", () => {
        let game = run(seeking(), "a", resize(0.0125), SEEKING);
        game = exchange(game, 1, radius(miles), "inside", SEEKING + 1);
        expect(possible(game, T).has(EVANS.id)).toBe(false);
        const fixed = run(game, "a", resize(0.125), T);
        expect(possible(fixed, T).has(EVANS.id)).toBe(true);
        expect(zoneMiles(projectView(fixed, "a", T), FULL)).toBe(0.125);
        const full = run(fixed, "a", resize(FULL), T + 1);
        expect(projectView(full, "b", T + 1)).not.toHaveProperty("zoneSizes");
    });

    it("refuses a zone above the game's size, no change, or another team", () => {
        const game = seeking();
        expect(reason(game, "a", resize(FULL + 0.01), SEEKING)).toBe(
            "zone-size",
        );
        expect(reason(game, "a", resize(FULL), SEEKING)).toBe("zone-size");
        expect(reason(game, "b", resize(0.125), SEEKING)).toBe("wrong-role");
        expect(reason(game, "a", resize(0.125), SEEKING - 1)).toBe(
            "wrong-phase",
        );
    });

    it("goes back to full size with a move", () => {
        let game = run(seeking(), "a", resize(0.125), SEEKING);
        game = run(game, "a", { type: "move", minutes: 10 }, T);
        expect(projectView(game, "b", T)).not.toHaveProperty("zoneSizes");
    });

    it("checks a hider's position against the smaller zone", () => {
        const near = {
            lat: UNION.lat + 0.2 / 69,
            lng: UNION.lng,
            accuracyMiles: 0.01,
        };
        const suggest = (size: number) =>
            analysis.withZone(size).suggest(radius(1), UNION.id, near);
        expect(suggest(FULL).answer).toEqual({ type: "code", code: "inside" });
        expect(suggest(0.125).reason).toContain("outside your zone");
    });
});

describe("ignored answers", () => {
    it("restores the zones an answer ruled out, and back again", () => {
        const game = asked();
        const narrowed = possible(game, T);
        expect(narrowed.size).toBeLessThan(board.stops.length);
        expect(possible(game, T, new Set([1])).size).toBe(board.stops.length);
        expect(possible(game, T, new Set())).toEqual(narrowed);
    });

    it("offers only answers that change the map", () => {
        let game = asked();
        const text: Question = { kind: "manual", text: "Can you see a park?" };
        game = run(game, "b", { type: "ask", question: text }, T);
        game = run(
            game,
            "a",
            {
                type: "answer",
                questionSeq: 2,
                answer: { type: "text", text: "Yes" },
            },
            T + 1,
        );
        game = run(game, "b", { type: "ask", question: radius(2) }, T + 2);
        game = run(
            game,
            "a",
            { type: "answer", questionSeq: 3, answer: { type: "unable" } },
            T + 3,
        );
        const view = projectView(game, "b", T + 3);
        const evidence = roundEvidence(view, FULL, analysis);
        expect(evidence.list).toEqual([view.exchanges[0]]);
        expect(evidence.confirmed).toHaveLength(1);
        expect(roundEvidence(view, FULL, { available: () => false })).toEqual({
            applicable: view.exchanges,
            list: [],
            confirmed: [],
        });
    });

    it("lasts through a reload for that game, team and round only", () => {
        const saved = new Map<string, string>();
        const storage = {
            getItem: (key: string) => saved.get(key) ?? null,
            setItem: (key: string, value: string) => void saved.set(key, value),
        };
        writeIgnored(storage, "game:b", 1, new Set([2, 5]));
        expect(readIgnored(storage, "game:b", 1)).toEqual(new Set([2, 5]));
        expect(readIgnored(storage, "game:b", 2)).toEqual(new Set());
        expect(readIgnored(storage, "game:a", 1)).toEqual(new Set());
        saved.set("denver-live:ignored:game:b", "{broken");
        expect(readIgnored(storage, "game:b", 1)).toEqual(new Set());
        expect(readIgnored(null, "game:b", 1)).toEqual(new Set());
    });
});

it("opens a round saved before moves existed", () => {
    const { round, ...rest } = seeking();
    expect(Object.keys(round).sort()).toEqual([
        "deadline",
        "exchanges",
        "lock",
        "stage",
        "startedAt",
    ]);
    const old = gameStateSchema.parse({ ...rest, round });
    const view = projectView(old, "b", SEEKING);
    expect(view).not.toHaveProperty("moves");
    expect(view.seekingStartedAt).toBe(SEEKING);
    expect(reason(old, "a", { type: "move", minutes: 10 }, SEEKING)).toBe(
        "accepted",
    );
});
