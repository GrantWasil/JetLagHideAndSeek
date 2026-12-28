import { readFileSync } from "node:fs";

import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import {
    ringAreaSqMi,
    ringContains,
    SIZE_GUIDANCE,
    SMALL_BOUNDARY,
} from "@/live/board";
import { createPlan } from "@/live/plan";
import {
    borderFromRing,
    editorReducer,
    startEditor,
    traceBorder,
} from "@/live/setup/border";
import { previewSetup, stopsInside } from "@/live/setup/draft";
import { buildFinalRun } from "@/live/setup/final-run";
import {
    type GameAction,
    gameDays,
    type GameDraft,
    openForm,
    reduceGame,
    sharedTemplate,
    staleReasons,
    startGame,
} from "@/live/setup/game-draft";
import { loadSnapRoads } from "@/live/setup/roads";
import {
    findStops,
    planDaySuggestion,
    planSuggestion,
    type SuggestForm,
} from "@/live/setup/suggest-request";
import type { SuggestRequest } from "@/live/setup/suggest-worker";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { type DayStop, parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);
const TUESDAY = "2026-12-22";
const day = serviceDay(catalog, TUESDAY);
const stopById = new Map(day.stops.map((stop) => [stop.id, stop]));
const UNION = "33727";
const AIRPORT = day.stops.find(
    ({ mode, name }) => mode === "rail" && name.startsWith("Denver Airport"),
)!;

class PageWorker {
    static created: PageWorker[] = [];
    onmessage?: (event: { data: unknown }) => void;
    private terminated = false;
    constructor() {
        PageWorker.created.push(this);
    }
    postMessage(request: unknown) {
        scope.postMessage = (data) => {
            if (!this.terminated)
                this.onmessage?.({ data: structuredClone(data) });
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

beforeAll(async () => {
    vi.stubGlobal("self", scope);
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("Worker", PageWorker);
    await import("@/live/setup/suggest-worker");
});
beforeEach(() => {
    PageWorker.created = [];
    vi.stubGlobal(
        "fetch",
        async (url: string) => new Response(readPublic(url)),
    );
});

const then = (game: GameDraft, ...actions: GameAction[]) =>
    actions.reduce(
        (current, action) => reduceGame(catalog, current, action),
        game,
    );
const setUp = (...actions: GameAction[]) =>
    then(
        startGame(catalog),
        {
            type: "firstDay",
            day: { date: TUESDAY, start: "10:00", end: "17:00" },
        },
        ...actions,
    );
const SMALL: GameAction = { type: "size", size: "small" };
const from = (id: string): GameAction => ({ type: "start", id });

function planned(game: GameDraft, form: SuggestForm) {
    const plan = planSuggestion(catalog, game.setup, form, {
        startMinute: 600,
        endMinute: 1020,
    });
    if (!plan.ok) throw new Error(plan.text);
    if (plan.method !== "travel") throw new Error("expected a trip search");
    return plan;
}

const search = (request: SuggestRequest) =>
    findStops(request, new AbortController().signal);

async function planFromStart(game: GameDraft, change?: Partial<SuggestForm>) {
    const form = { ...openForm(game, "fromStart"), ...change };
    const { request, routeIds } = planned(game, form);
    const { proposal, reach, ids } = await search(request);
    if (!proposal || !reach) throw new Error("expected a border");
    const use: GameAction = {
        type: "useSuggestion",
        suggest: {
            type: "suggest",
            stopIds: ids,
            routeIds,
            startStopId: form.startId!,
            border: proposal.border,
        },
        settings: {
            limit: Number(form.limit),
            chosenRoutesOnly: form.chosenRoutesOnly,
            start: form.start,
        },
        start: form.time,
    };
    const reached = [...reach.rideIds, ...reach.runOnlyIds];
    return { ...proposal, ids, reach, reached, use };
}

async function suggestInside(game: GameDraft, start: "fixed" | "varied") {
    const form = { ...openForm(game), start };
    return { form, ...(await search(planned(game, form).request)) };
}

async function finishesFrom({ lat, lng }: DayStop, hidingMinutes: number) {
    const timetable = await loadTimetable(catalog, day);
    const rides = reachableStops(timetable, {
        origin: { lat, lng },
        departureMinutes: 600,
        hidingMinutes,
    });
    return {
        rides,
        withRuns: new Map([
            ...rides,
            ...buildFinalRun(day.stops)(rides, hidingMinutes),
        ]),
    };
}

function boardOf(game: GameDraft): string[] {
    const { setup } = game;
    const picked = previewSetup(catalog, setup);
    const excluded = new Set(picked.excludedStopIds);
    const lines = new Set(picked.routeIds);
    const stopIds = stopsInside(day.stops, picked.boundary)
        .filter(
            ({ id, alightRouteIds }) =>
                !excluded.has(id) &&
                alightRouteIds.some((route) => lines.has(route)),
        )
        .map(({ id }) => id);
    const result = createPlan(catalog, sharedTemplate(catalog, game), {
        days: [{ date: TUESDAY, startMinute: 600, endMinute: 1020, stopIds }],
        suggestion: game.used!.settings,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return [...result.boards.values()][0].stops.map(({ id }) => id).sort();
}
const holds = (ring: Parameters<typeof ringContains>[0], id: string) => {
    const { lng, lat } = stopById.get(id)!;
    return ringContains(ring, [lng, lat]);
};

describe("a plan from the start", () => {
    test("opens on the star with a short list and every route", () => {
        const game = setUp(from(UNION));
        expect(openForm(game, "fromStart")).toMatchObject({
            start: "fixed",
            startId: UNION,
            time: "10:00",
            limit: "150",
            chosenRoutesOnly: false,
        });
        expect(openForm(then(game, SMALL), "fromStart").limit).toBe("45");
        const noStar = setUp();
        const form = openForm(noStar, "fromStart");
        expect(planSuggestion(catalog, noStar.setup, form)).toMatchObject({
            ok: false,
            field: "start",
        });
        expect(
            planSuggestion(catalog, game.setup, {
                ...openForm(game, "fromStart"),
                limit: "501",
            }),
        ).toMatchObject({ ok: false, field: "limit" });
    });

    test.each([
        ["small", 30],
        ["medium", 60],
    ] as const)(
        "borders a %s game around stops the start reaches, past the old border",
        async (size, minutes) => {
            expect(
                ringContains(SMALL_BOUNDARY, [AIRPORT.lng, AIRPORT.lat]),
            ).toBe(false);
            const game = setUp({ type: "size", size }, from(AIRPORT.id));
            const { border, ids, reach, reached, reachableOutside } =
                await planFromStart(game);
            const { rides, withRuns } = await finishesFrom(AIRPORT, minutes);
            expect(new Set(reach.rideIds)).toEqual(new Set(rides.keys()));
            expect(new Set(reached)).toEqual(new Set(withRuns.keys()));
            expect(reach.runOnlyIds.length).toBeGreaterThan(0);
            expect(reachableOutside).toBe(
                reached.filter((id) => !holds(border.ring, id)).length,
            );

            expect(ids.length).toBeGreaterThan(0);
            expect(ids.length).toBeLessThanOrEqual(size === "small" ? 45 : 150);
            expect(ids.filter((id) => !withRuns.has(id))).toEqual([]);
            expect(ids.filter((id) => !holds(border.ring, id))).toEqual([]);
            expect(holds(border.ring, AIRPORT.id)).toBe(true);
            expect(ringAreaSqMi(border.ring)).toBeLessThanOrEqual(
                SIZE_GUIDANCE[size].areaSqMi[1],
            );
        },
    );

    test("doesn't depend on the border it replaces", async () => {
        const game = setUp(SMALL, from(UNION));
        const nowhere = borderFromRing([
            [-105.0, 41],
            [-104.9, 41],
            [-104.9, 41.1],
            [-105.0, 41],
        ]);
        const elsewhere = then(game, { type: "boundary", border: nowhere });
        const plan = await planFromStart(game);
        const other = await planFromStart(elsewhere);
        expect(other.ids).toEqual(plan.ids);
        expect(other.border.ring).toEqual(plan.border.ring);
    });

    test("only narrows where hiders may finish when it keeps to the chosen routes", async () => {
        const game = setUp(SMALL, from(UNION));
        const every = await planFromStart(game);
        const chosen = await planFromStart(game, { chosenRoutesOnly: true });
        const modes = (ids: string[]) =>
            new Set(ids.map((id) => stopById.get(id)!.mode));
        expect(modes(every.ids)).toEqual(new Set(["rail", "bus"]));
        expect(modes(chosen.ids)).toEqual(new Set(["rail"]));
        expect(chosen.reached).toEqual(every.reached);
    });

    test("counts stops added by hand once, wherever they are, and keeps exclusions", async () => {
        const first = setUp(SMALL, from(UNION));
        const plan = await planFromStart(first);
        const [excluded] = plan.ids;
        const near = plan.reached.find(
            (id) => holds(plan.border.ring, id) && !plan.ids.includes(id),
        )!;
        const far = AIRPORT.id;
        const edited = then(
            first,
            plan.use,
            { type: "stops", ids: [excluded], excluded: true },
            { type: "stops", ids: [near, far], excluded: false },
        );
        const again = await planFromStart(edited);
        expect(again.addedOutside).toBe(1);
        expect(again.ids).toHaveLength(44);
        for (const id of [excluded, near, far])
            expect(again.ids).not.toContain(id);
        expect(boardOf(then(edited, again.use))).toEqual(
            [...again.ids, near].sort(),
        );
    });

    test("finds nothing without service at that hour", async () => {
        const { request } = planned(setUp(SMALL, from(UNION)), {
            ...openForm(setUp(SMALL, from(UNION)), "fromStart"),
        });
        const night = { startMinute: 180, endMinute: 181 };
        const found = await search({
            ...request,
            input: { ...request.input, hidingMinutes: 1, hours: night },
        });
        expect(found.ids).toEqual([]);
        expect(found.proposal).toBeUndefined();
    });
});

describe("the planned border", () => {
    test("follows the roads that the editor already holds", async () => {
        const { border } = await planFromStart(setUp(from(UNION)));
        const roads = await loadSnapRoads("roads");
        expect(traceBorder(border.corners).ring).toEqual(border.ring);
        const onRoads = border.corners.filter((corner) => corner.roads.length);
        expect(onRoads.length).toBeGreaterThan(border.corners.length / 3);
        for (const { road } of onRoads.flatMap((corner) => corner.roads))
            expect(roads).toContain(road);

        const legs = (corners: typeof border.corners) =>
            traceBorder(corners).legs.filter((leg) => leg.length > 2).length;
        const after = border.corners.findIndex(
            (_, i) => traceBorder(border.corners).legs[i].length > 2,
        );
        const inserted = editorReducer(
            startEditor("edit", border),
            { type: "insert", after },
            { roads, zoom: 11 },
        );
        expect(inserted.note).toBeNull();
        expect(inserted.corners).toHaveLength(border.corners.length + 1);
        expect(legs(inserted.corners)).toBeGreaterThanOrEqual(
            legs(border.corners),
        );
    });

    test("still arrives when the roads don't load", async () => {
        vi.resetModules();
        const fresh = await import("@/live/setup/suggest-request");
        vi.stubGlobal("fetch", async (url: string) =>
            /highways|roads/.test(url)
                ? new Response("", { status: 503 })
                : new Response(readPublic(url)),
        );
        const game = setUp(SMALL, from(UNION));
        const { request } = planned(game, openForm(game, "fromStart"));
        const { ids, proposal } = await fresh.findStops(
            request,
            new AbortController().signal,
        );
        expect(ids).toHaveLength(45);
        expect(
            proposal!.border.corners.flatMap((corner) => corner.roads),
        ).toEqual([]);
        for (const id of ids)
            expect(holds(proposal!.border.ring, id)).toBe(true);
    });

    test("a cancelled plan never starts a search", async () => {
        const game = setUp(from(UNION));
        const { request } = planned(game, openForm(game, "fromStart"));
        const controller = new AbortController();
        const answer = findStops(request, controller.signal);
        controller.abort();
        await expect(answer).rejects.toThrow();
        expect(PageWorker.created).toHaveLength(0);
    });
});

describe("using and undoing a plan", () => {
    const { ring: moved } = borderFromRing(
        SMALL_BOUNDARY.map(([lng, lat]) => [lng, lat - 0.01]),
    );
    const ringOf = (game: GameDraft) => game.setup.draft.border.ring;
    const before = setUp(
        SMALL,
        { type: "boundary", border: borderFromRing(moved) },
        { type: "routes", ids: ["15"], on: true },
        { type: "stops", ids: ["33704"], excluded: true },
    );

    test("creates the game that the preview showed", async () => {
        const plan = await planFromStart(before, { startId: UNION });
        const used = then(before, plan.use);
        expect(staleReasons(used)).toEqual([]);
        expect(ringOf(used)).toEqual(plan.border.ring);
        expect(boardOf(used)).toEqual([...plan.ids].sort());
        expect(sharedTemplate(catalog, used)).toMatchObject({
            boundary: plan.border.ring,
            startStopId: UNION,
            excludedStopIds: ["33704"],
        });
        expect(ringOf(before)).toEqual(moved);
    });

    test("one undo brings back everything, even after suggesting again", async () => {
        const plan = await planFromStart(before, {
            startId: UNION,
            time: "10:30",
        });
        const used = then(before, plan.use);
        expect(gameDays(used)[0].start).toBe("10:30");
        expect(openForm(used)).toMatchObject({
            mode: "inside",
            start: "spaced",
            startId: UNION,
            limit: "100",
        });
        const again = await suggestInside(used, "fixed");
        expect(again.proposal).toBeUndefined();
        const reopened = then(used, {
            type: "boundary",
            border: borderFromRing(ringOf(used)),
        });
        const resuggested = then(used, {
            ...plan.use,
            suggest: {
                type: "suggest",
                stopIds: again.ids,
                routeIds: [],
                startStopId: UNION,
            },
        } as GameAction);
        expect(ringOf(resuggested)).toEqual(plan.border.ring);
        for (const game of [used, reopened, resuggested]) {
            const undone = then(game, { type: "undoSuggestion" });
            expect(undone.setup.draft).toEqual(before.setup.draft);
            expect(gameDays(undone)).toEqual(gameDays(before));
        }
    });

    test("a border edited after the plan stays through suggest again and undo", async () => {
        const plan = await planFromStart(before, { startId: UNION });
        const used = then(before, plan.use);
        const tighter = borderFromRing(SMALL_BOUNDARY);
        const edited = then(used, { type: "boundary", border: tighter });
        expect(staleReasons(edited)).toEqual(["border"]);

        const { ids } = await suggestInside(edited, "fixed");
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.filter((id) => !holds(SMALL_BOUNDARY, id))).toEqual([]);

        const undone = then(edited, { type: "undoSuggestion" });
        expect(ringOf(undone)).toEqual(SMALL_BOUNDARY);
        expect(undone.setup.draft.routeIds).toEqual(
            before.setup.draft.routeIds,
        );
        expect(undone.setup.draft.startStopId).toBeUndefined();
    });
});

describe("one start inside a border", () => {
    test("counts a final run on the first day and on later days", async () => {
        const game = setUp(SMALL, from(UNION));
        const inside = await suggestInside(game, "fixed");
        const { rides, withRuns } = await finishesFrom(
            stopById.get(UNION)!,
            30,
        );
        const byRun = inside.ids.filter((id) => !rides.has(id));
        expect(byRun.length).toBeGreaterThan(0);
        expect(inside.ids.filter((id) => !withRuns.has(id))).toEqual([]);

        const later = planDaySuggestion(
            catalog,
            sharedTemplate(catalog, game),
            { date: TUESDAY, startMinute: 600, endMinute: 1020 },
            { limit: 100, start: "fixed", chosenRoutesOnly: false },
        );
        if (!later.ok) throw new Error(later.text);
        if (later.method !== "travel") throw new Error("expected a search");
        expect((await search(later.request)).ids).toEqual(inside.ids);
    });

    test("different starts still count rides alone", async () => {
        const { ids, reach } = await suggestInside(setUp(SMALL), "varied");
        expect(ids.length).toBeGreaterThan(0);
        expect(reach).toBeUndefined();
    });
});
