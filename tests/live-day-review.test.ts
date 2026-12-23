import { readFileSync } from "node:fs";

import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { createBoard, type Setup, starterSetup } from "@/live/board";
import type { PlayDay, SuggestionSettings } from "@/live/plan";
import {
    approvedDays,
    type ReviewAction,
    reviewDays,
    type ReviewGame,
    type ReviewState,
    searchDay,
    startReview,
} from "@/live/setup/day-review";
import { parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);

const SATURDAY = "2026-12-26";
const SUNDAY = "2027-01-03";
const MONDAY = "2027-01-04";
const UNION = "33727";
const WEEKDAY_ONLY = "10287";

const on = (date: string, startMinute = 600, endMinute = 1020): PlayDay => ({
    date,
    startMinute,
    endMinute,
});
const template: Setup = {
    ...starterSetup(catalog, "medium", SATURDAY),
    routeIds: catalog.routes.map(({ id }) => id),
    startStopId: UNION,
};
const VARIED: SuggestionSettings = {
    limit: 500,
    start: "varied",
    chosenRoutesOnly: false,
};
const FIXED: SuggestionSettings = { ...VARIED, start: "fixed" };

function eligibleOn(date: string, setup = template): string[] {
    const result = createBoard(catalog, { ...setup, date });
    if (!result.ok) throw new Error("expected a playable date");
    return result.board.stops.map(({ id }) => id);
}

class PageWorker {
    static created: PageWorker[] = [];
    terminated = false;
    onmessage?: (event: { data: unknown }) => void;

    constructor() {
        PageWorker.created.push(this);
    }
    postMessage(request: unknown) {
        scope.postMessage = (data) => {
            if (!this.terminated) this.onmessage?.({ data });
        };
        scope.onmessage?.({ data: structuredClone(request) });
    }
    terminate() {
        this.terminated = true;
    }
}
const scope: {
    onmessage?: (event: { data: unknown }) => void;
    postMessage?: (data: unknown) => void;
} = {};
let online: boolean;

beforeAll(async () => {
    vi.stubGlobal("self", scope);
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("Worker", PageWorker);
    await import("@/live/setup/suggest-worker");
});
beforeEach(() => {
    PageWorker.created = [];
    online = true;
    vi.stubGlobal("fetch", async (url: string) => {
        if (!online) throw new TypeError("offline");
        return new Response(readPublic(url));
    });
});

function review(game: Partial<ReviewGame> & Pick<ReviewGame, "days">) {
    const full: ReviewGame = { catalog, template, ...game };
    let state = startReview(full);
    const session = {
        get state() {
            return state;
        },
        get date() {
            return state.days[state.at].date;
        },
        do(action: ReviewAction) {
            state = reviewDays(full, state, action);
            return session;
        },
        async search() {
            const { stage } = state;
            if (stage.status !== "searching") throw new Error(stage.status);
            const { request } = stage;
            await new Promise<void>((resolve) =>
                searchDay(request, (suggestion) => {
                    session.do({ type: "found", request, suggestion });
                    resolve();
                }),
            );
            return session;
        },
    };
    return session;
}

function stopsOf({ stage }: ReviewState): string[] {
    if (stage.status !== "ready") throw new Error(stage.status);
    return stage.board.stops.map(({ id }) => id);
}
const reason = ({ stage }: ReviewState) =>
    stage.status === "blocked" ? stage.text : stage.status;

describe("reviewing suggested days", () => {
    test("searches each extra date and approves its own stops and hours", async () => {
        const days = [on(SATURDAY), on(SUNDAY, 750, 1440), on(MONDAY, 0, 60)];
        const eligible = eligibleOn(SATURDAY);
        const firstStopIds = [eligible[7], eligible[1], eligible[300]];
        const session = review({ days, suggestion: VARIED, firstStopIds });

        expect(session.date).toBe(SUNDAY);
        await session.search();
        const sunday = stopsOf(session.state);
        expect(sunday).toHaveLength(500);
        expect(approvedDays(session.state)).toBeNull();

        session.do({ type: "next" });
        expect(session.date).toBe(MONDAY);
        await session.search();
        const monday = stopsOf(session.state);
        expect(monday.length).toBeGreaterThan(0);
        expect(monday).not.toEqual(sunday);

        const approved = approvedDays(session.state);
        expect(approved).toMatchObject(days);
        expect(approved?.[0].stopIds).toEqual(firstStopIds);
        for (const [i, picked] of [sunday, monday].entries()) {
            const { date, stopIds } = approved![i + 1];
            expect([...stopIds!].sort()).toEqual([...picked].sort());
            const running = new Set(eligibleOn(date));
            expect(picked.filter((id) => !running.has(id))).toEqual([]);
        }
        expect(PageWorker.created).toHaveLength(2);
    });

    test("shows the first day's exact picks and never searches again for them", () => {
        const firstStopIds = eligibleOn(SATURDAY).slice(40, 52);
        const session = review({
            days: [on(SATURDAY), on(SUNDAY)],
            suggestion: VARIED,
            firstStopIds,
        }).do({ type: "back" });
        expect(session.date).toBe(SATURDAY);
        expect(stopsOf(session.state)).toEqual(firstStopIds);
        expect(approvedDays(session.state)).toBeNull();
    });

    test("opens on an earlier extra date and keeps the picks on their own date", async () => {
        const firstStopIds = eligibleOn(SUNDAY).slice(0, 3);
        const session = review({
            days: [on(SUNDAY), on(SATURDAY)],
            suggestion: VARIED,
            firstStopIds,
        });
        expect(session.date).toBe(SATURDAY);
        await session.search();
        session.do({ type: "next" });
        expect(session.date).toBe(SUNDAY);
        expect(
            approvedDays(session.state)?.map(({ date, stopIds }) => [
                date,
                stopIds?.length,
            ]),
        ).toEqual([
            [SATURDAY, 500],
            [SUNDAY, 3],
        ]);

        const manual = review({
            days: [on(SUNDAY), on(SATURDAY)],
            firstStopIds,
        });
        expect(manual.date).toBe(SATURDAY);
    });

    test("keeps a finished day across Back, without accepting it", async () => {
        const session = review({
            days: [on(SATURDAY), on(SUNDAY)],
            suggestion: FIXED,
        });
        await session.search();
        const saturday = stopsOf(session.state);
        session.do({ type: "next" }).do({ type: "back" });
        expect(stopsOf(session.state)).toEqual(saturday);
        expect(approvedDays(session.state)).toBeNull();
        session.do({ type: "next" });
        await session.search();
        session.do({ type: "back" });
        expect(approvedDays(session.state)).toBeNull();
        session.do({ type: "next" });
        expect(approvedDays(session.state)).toHaveLength(2);
        expect(PageWorker.created).toHaveLength(2);
    });

    test("can't move on before the day's stops are ready", () => {
        const session = review({
            days: [on(SATURDAY), on(SUNDAY)],
            suggestion: VARIED,
        }).do({ type: "next" });
        expect(session.date).toBe(SATURDAY);
        expect(approvedDays(session.state)).toBeNull();
    });

    test("stops a cancelled search and ignores its answer", async () => {
        const session = review({
            days: [on(SATURDAY), on(SUNDAY)],
            suggestion: FIXED,
            firstStopIds: eligibleOn(SATURDAY).slice(0, 5),
        });
        const { stage } = session.state;
        if (stage.status !== "searching") throw new Error(stage.status);
        const { request } = stage;
        const answers: unknown[] = [];
        const cancel = searchDay(request, (answer) => answers.push(answer));
        cancel();
        await vi.waitFor(() =>
            expect(PageWorker.created[0].terminated).toBe(true),
        );

        session.do({ type: "back" });
        const late = { ids: [UNION], reachableCandidateCount: 1, samples: [] };
        session.do({ type: "found", request, suggestion: late });
        expect(stopsOf(session.state)).toHaveLength(5);

        session.do({ type: "next" });
        session.do({ type: "found", request, suggestion: late });
        expect(session.state.stage.status).toBe("searching");
        await session.search();
        expect(stopsOf(session.state)).toHaveLength(500);
        expect(answers).toEqual([]);
    });

    test("offers another try after a failed load and doesn't accept it", async () => {
        online = false;
        const session = review({ days: [on(SUNDAY)], suggestion: FIXED });
        await session.search();
        expect(session.state.stage.status).toBe("unavailable");
        expect(approvedDays(session.state)).toBeNull();
        session.do({ type: "next" });
        expect(session.state.stage.status).toBe("unavailable");

        online = true;
        session.do({ type: "retry" });
        expect(approvedDays(session.state)).toBeNull();
        await session.search();
        expect(approvedDays(session.state)).toMatchObject([
            { date: SUNDAY, startMinute: 600, endMinute: 1020 },
        ]);
        expect(stopsOf(session.state)).toHaveLength(500);
    });

    test("says when no stop can be reached during the hours", () => {
        const session = review({ days: [on(SUNDAY)], suggestion: FIXED });
        const { stage } = session.state;
        if (stage.status !== "searching") throw new Error(stage.status);
        session.do({
            type: "found",
            request: stage.request,
            suggestion: { ids: [], reachableCandidateCount: 0, samples: [] },
        });
        expect(reason(session.state)).toMatch(/within 60 min/);
        expect(approvedDays(session.state)).toBeNull();
    });

    test("refuses first picks that don't fit instead of dropping them", () => {
        const eligible = eligibleOn(SATURDAY);
        const opened = (firstStopIds: string[]) =>
            review({
                days: [on(SATURDAY), on(SUNDAY)],
                suggestion: VARIED,
                firstStopIds,
            });
        const gone = opened([eligible[0], "gone"]);
        expect(gone.date).toBe(SATURDAY);
        expect(reason(gone.state)).toMatch(/^1 of the chosen stops/);
        expect(gone.do({ type: "next" }).date).toBe(SATURDAY);
        expect(opened(eligible.slice(0, 900)).date).toBe(SUNDAY);
        expect(reason(opened(eligible.slice(0, 901)).state)).toMatch(
            /901.*900/,
        );
    });
});

describe("reviewing days without suggestions", () => {
    test("uses every eligible stop of each date, less the excluded ones", () => {
        const all = review({ days: [on(SUNDAY), on(MONDAY)] });
        expect(stopsOf(all.state)).toHaveLength(5366);
        expect(stopsOf(all.do({ type: "next" }).state)).toHaveLength(6086);
        expect(approvedDays(all.state)).toEqual([on(SUNDAY), on(MONDAY)]);

        const [excluded] = eligibleOn(SUNDAY);
        const fewer = review({
            days: [on(SUNDAY), on(MONDAY)],
            template: { ...template, excludedStopIds: [excluded] },
        });
        expect(stopsOf(fewer.state)).toHaveLength(5365);
        expect(stopsOf(fewer.state)).not.toContain(excluded);
        expect(PageWorker.created).toHaveLength(0);
    });

    test("leaves server fields out of an edited day", () => {
        const saved = { ...on(MONDAY), key: "3-2027-01-04", count: 12 };
        expect(approvedDays(review({ days: [saved] }).state)).toEqual([
            on(MONDAY),
        ]);
    });
});

describe("dates that can't be played", () => {
    const name = catalog.stops.find(({ id }) => id === WEEKDAY_ONLY)?.name;
    const sundayRoutes = new Set(
        serviceDay(catalog, SUNDAY).routes.map(({ id }) => id),
    );
    const notOnSunday = catalog.routes.filter(
        ({ id }) => !sundayRoutes.has(id),
    );

    test("an all-lines search can use replacements for retired lines", () => {
        const session = review({
            days: [on(SATURDAY)],
            template: { ...template, routeIds: ["retired"] },
            suggestion: VARIED,
        });
        expect(session.state.stage.status).toBe("searching");
    });

    test.each<[string, string, Partial<Setup>, RegExp]>([
        ["a date past the schedule", "2027-06-01", {}, /schedule here covers/],
        [
            "a meeting stop gone from every date",
            SATURDAY,
            { startStopId: "retired" },
            /new game.*meeting stop/i,
        ],
        [
            "chosen lines gone from every date",
            SATURDAY,
            { routeIds: ["retired"] },
            /new game.*lines/i,
        ],
        [
            "a start without service",
            SUNDAY,
            { startStopId: WEEKDAY_ONLY },
            new RegExp(`^${name} has no service on Jan 3, 2027`),
        ],
        [
            "routes that don't run",
            SUNDAY,
            { routeIds: notOnSunday.map(({ id }) => id) },
            /no stops/i,
        ],
    ])("explains %s and starts no search", (_, date, change, text) => {
        for (const suggestion of [
            undefined,
            { ...VARIED, chosenRoutesOnly: true },
            { ...FIXED, chosenRoutesOnly: true },
        ]) {
            const session = review({
                days: [on(date)],
                template: { ...template, ...change },
                suggestion,
            });
            expect(reason(session.state)).toMatch(text);
            expect(approvedDays(session.state)).toBeNull();
        }
        expect(PageWorker.created).toHaveLength(0);
    });
});
