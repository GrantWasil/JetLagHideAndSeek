import { expect, test } from "vitest";

import type { Command, TeamId } from "@/live/protocol";
import {
    createGame,
    decide,
    type GameState,
    visibleRevision,
} from "@/live/round";
import type { CommandBody } from "@/live/screen";

import { publicStatus, retryDelay } from "./listing";

const HOUR = 3_600_000;

function play(state: GameState, team: TeamId, body: CommandBody, now: number) {
    const command = {
        ...body,
        id: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
        expectedRevision: visibleRevision(state, team),
    } as Command;
    const rules = { hidingMinutes: 30, eligibleStopIds: new Set(["s1"]) };
    const decision = decide({ rules, state, team, command, now });
    if (!decision.ok) throw new Error(decision.reason);
    return decision.state;
}

test("the sequence moves only when the public status does", () => {
    let state = createGame();
    const seen = [publicStatus(state)];
    for (const [hider, seeker, start] of [
        ["a", "b", HOUR],
        ["b", "a", 3 * HOUR],
    ] as const) {
        const steps: [TeamId, CommandBody, number][] = [
            [hider, { type: "start" }, start],
            [hider, { type: "lock", stationId: "s1" }, start + 1],
            [
                seeker,
                { type: "ask", question: { kind: "manual", text: "Where?" } },
                start + HOUR,
            ],
            [seeker, { type: "finish" }, start + HOUR + 1],
            [seeker, { type: "swap" }, start + HOUR + 2],
        ];
        for (const [team, body, now] of steps) {
            state = play(state, team, body, now);
            seen.push(publicStatus(state));
        }
    }
    const playing = (sequence: number) => ({ status: "playing", sequence });
    const between = (sequence: number) => ({ status: "between", sequence });
    expect(seen).toEqual([
        { status: "waiting", sequence: 0 },
        ...[playing(1), playing(1), playing(1), between(2), between(2)],
        ...[playing(3), playing(3), playing(3), between(4), between(4)],
    ]);
});

test("a refused update is retried soon, then at most every ten minutes", () => {
    expect([0, 1, 2].map(retryDelay)).toEqual([5_000, 10_000, 20_000]);
    expect(retryDelay(50)).toBe(600_000);
});
