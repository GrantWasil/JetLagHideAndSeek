import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import {
    MEDIUM_BOUNDARY,
    type Setup,
    type Size,
    SMALL_BOUNDARY,
    starterSetup,
} from "@/live/board";
import type { PlayDay, SuggestionSettings } from "@/live/plan";
import { approvedDays, reviewDays, startReview } from "@/live/setup/day-review";
import {
    initialSetup,
    previewSetup,
    reduceSetup,
    type SetupAction,
    type SetupState,
    stopsInside,
} from "@/live/setup/draft";
import { spacedStops, type SpacingInput } from "@/live/setup/spacing";
import {
    planDaySuggestion,
    planSuggestion,
    type SuggestForm,
    suggestForm,
} from "@/live/setup/suggest-request";
import { type DayStop, parseCatalog, serviceDay } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const allRouteIds = catalog.routes.map(({ id }) => id);
const SATURDAY = "2026-12-26";
const MONDAY = "2026-12-28";
const UNION = "33727";
const LAKEWOOD = "34237";

beforeEach(() => {
    const unexpected = () => {
        throw new Error("a spaced list loads nothing");
    };
    vi.stubGlobal("fetch", unexpected);
    vi.stubGlobal("Worker", unexpected);
});

const MILES_PER_DEGREE = 69;

function stop(
    id: string,
    miles: number,
    mode: "rail" | "bus" = "bus",
    lines = 1,
): DayStop {
    const alightRouteIds = Array.from({ length: lines }, (_, i) => `L${i}`);
    return {
        id,
        name: id,
        lat: 39.7 + miles / MILES_PER_DEGREE,
        lng: -105,
        mode,
        routeIds: alightRouteIds,
        alightRouteIds,
    };
}
const pick = (candidates: DayStop[], input: Partial<SpacingInput> = {}) =>
    spacedStops({
        candidates,
        retained: [],
        slots: candidates.length,
        radiusMiles: 0.25,
        ...input,
    });

describe("spacing out stops", () => {
    test("ranks rail by drop-off lines and literal ID, deferring overlapping zones", () => {
        const rail = [
            {
                ...stop("9", 0, "rail"),
                routeIds: ["L0", "pickup-only", "another-pickup"],
            },
            stop("10", 1, "rail"),
            stop("busy", 2, "rail", 3),
            stop("close", 2.4, "rail", 2),
            stop("apart", 2.6, "rail", 2),
        ];
        expect(pick(rail, { slots: 4 })).toEqual(["busy", "apart", "10", "9"]);
        expect(pick(rail)).toEqual(["busy", "apart", "10", "9", "close"]);
        expect(pick(rail, { slots: 2 })).toEqual(["busy", "apart"]);
        expect(pick(rail, { slots: 3, radiusMiles: 0.05 })).toEqual([
            "busy",
            "apart",
            "close",
        ]);
    });

    test("prefers rail, then lines, then distance near the widest gap", () => {
        const held = [stop("held", 0)];
        const first = (...stops: DayStop[]) =>
            pick(stops, { retained: held, slots: 1, radiusMiles: 6 })[0];
        const far = stop("far", 10);
        expect(first(far, stop("rail", 9.1, "rail"))).toBe("rail");
        expect(first(far, stop("rail", 8.9, "rail"))).toBe("far");
        expect(first(far, stop("lines", 9.1, "bus", 2))).toBe("lines");
        expect(first(far, stop("lines", 8.9, "bus", 2))).toBe("far");
        expect(
            first(stop("rail", 9.1, "rail"), stop("lines", 10, "bus", 9)),
        ).toBe("rail");
        expect(first(stop("a", 9.5), far)).toBe("far");
        expect(first(stop("9", 10), stop("10", 10))).toBe("10");
    });

    test("measures from stops already held without listing them again", () => {
        const held = [stop("held", 0), stop("held too", 10)];
        const buses = [stop("near", 1), stop("middle", 5), stop("end", 9)];
        expect(pick(buses, { retained: held })).toEqual([
            "middle",
            "end",
            "near",
        ]);
        const station = stop("station", 0.3, "rail");
        expect(pick([station, ...buses], { retained: held, slots: 1 })).toEqual(
            ["middle"],
        );
    });

    test("starts a bus-only board at the stop with the most lines", () => {
        const buses = [
            stop("b", 0),
            stop("hub", 2, "bus", 4),
            stop("c", 3),
            stop("a", 9),
        ];
        expect(pick(buses, { slots: 2 })).toEqual(["hub", "a"]);
        expect(pick([stop("b", 0), stop("a", 5)], { slots: 1 })).toEqual(["a"]);
    });

    test("lists stops that share a place once each, and never more than exist", () => {
        const pair = [stop("b", 0), stop("a", 0), stop("c", 0)];
        expect(pick(pair, { slots: 10 })).toEqual(["a", "b", "c"]);
        expect(pick([...pair, pair[0]], { retained: [pair[2]] })).toEqual([
            "a",
            "b",
        ]);
        expect(pick([stop("only", 0)], { slots: 10 })).toEqual(["only"]);
        expect(pick([], { slots: 10 })).toEqual([]);
        expect(pick(pair, { slots: 0 })).toEqual([]);
    });
});

const SPACED: SuggestionSettings = {
    limit: 500,
    start: "spaced",
    chosenRoutesOnly: false,
};
const on = (date: string, startMinute = 600, endMinute = 1020): PlayDay => ({
    date,
    startMinute,
    endMinute,
});
const everyLine = (size: Size, date: string): Setup => ({
    ...starterSetup(catalog, size, date),
    routeIds: allRouteIds,
});

function dayInput(
    template: Setup,
    day: PlayDay,
    settings = SPACED,
): SpacingInput {
    const plan = planDaySuggestion(catalog, template, day, settings);
    if (!plan.ok) throw new Error(plan.text);
    if (plan.method !== "spaced") throw new Error("expected a spaced list");
    return plan.input;
}

describe("the lists approved for the two Denver boards", () => {
    test.each<[string, Size, number, string]>([
        [
            SATURDAY,
            "small",
            100,
            "a270674d4344e2db92e8804915a4e899d5dcfdcde320dcdd52c5503ffabfea46",
        ],
        [
            SATURDAY,
            "medium",
            500,
            "fe89774c40eca2135c4964479b5a926cd3647e220e270ae2328c504a55e8780f",
        ],
        [
            MONDAY,
            "small",
            100,
            "a91b564fc132180b9d58220d61f4f2f38eac6341d5a5dc675e13601c93b39d87",
        ],
        [
            MONDAY,
            "medium",
            500,
            "50746e49c105dc41a6a438f80a582a28a3dbb76aca42b5181e6e33021983d986",
        ],
    ])("%s %s", (date, size, limit, approvedIdHash) => {
        const input = dayInput(everyLine(size, date), on(date), {
            ...SPACED,
            limit,
        });
        const ids = spacedStops(input);
        const picked = new Set(ids);
        expect(picked.size).toBe(limit);
        const stations = input.candidates.filter(
            (stop) => picked.has(stop.id) && stop.mode === "rail",
        );
        expect(stations).toHaveLength(size === "small" ? 28 : 58);
        const idHash = createHash("sha256").update(ids.join(",")).digest("hex");
        expect(idHash).toBe(approvedIdHash);
        const reversed = [...input.candidates].reverse();
        expect(spacedStops({ ...input, candidates: reversed })).toEqual(ids);
    });
});

describe("Suggest stops by default", () => {
    const run = (...actions: SetupAction[]) =>
        actions.reduce(
            (state, action) => reduceSetup(catalog, state, action),
            initialSetup(catalog, SATURDAY, "small"),
        );
    const plan = (
        state: SetupState,
        form: Partial<SuggestForm> = {},
        hours?: { startMinute: number; endMinute: number },
    ) =>
        planSuggestion(
            catalog,
            state,
            { ...suggestForm(state.draft.size), ...form },
            hours,
        );
    function listed(...args: Parameters<typeof plan>) {
        const result = plan(...args);
        if (!result.ok) throw new Error(result.text);
        if (result.method !== "spaced") throw new Error("expected spacing");
        return { ...result, ids: spacedStops(result.input) };
    }
    const inside = stopsInside(
        serviceDay(catalog, SATURDAY).stops,
        SMALL_BOUNDARY,
    );

    test("fills the size guide from every stop inside the border", () => {
        const small = listed(run());
        expect(small.ids).toHaveLength(100);
        expect(small.input.candidates).toEqual(inside);
        expect(small.routeIds).toEqual(allRouteIds);
        const medium = listed(run({ type: "size", size: "medium" }));
        expect(medium.ids).toHaveLength(500);
        expect(medium.input.candidates).toEqual(
            stopsInside(serviceDay(catalog, SATURDAY).stops, MEDIUM_BOUNDARY),
        );
        expect(listed(run(), { limit: "40" }).ids).toEqual(
            small.ids.slice(0, 40),
        );
        expect(plan(run(), { limit: "101" })).toMatchObject({
            ok: false,
            field: "limit",
        });
    });

    test("ignores the start, the hiding time and the hours", () => {
        const { ids } = listed(run());
        const night = { startMinute: 180, endMinute: 181 };
        expect(listed(run({ type: "start", id: UNION })).ids).toEqual(ids);
        for (const value of ["1", "120", "not yet"])
            expect(
                listed(run({ type: "hidingMinutes", value }), {}, night).ids,
            ).toEqual(ids);
        expect(plan(run({ type: "radiusMiles", value: "0" }))).toMatchObject({
            ok: false,
        });
    });

    test("depends on the date and the zone radius", () => {
        const { ids } = listed(run());
        for (const action of [
            { type: "date", date: MONDAY },
            { type: "radiusMiles", value: "0.5" },
        ] as const)
            expect(listed(run(action)).ids).not.toEqual(ids);
    });

    test("counts hand additions once and spreads new stops around them", () => {
        const { ids } = listed(run());
        const added = inside.filter(({ id }) => !ids.includes(id)).slice(0, 5);
        const addedIds = added.map(({ id }) => id);
        const excluded = ids[0];
        const outside = serviceDay(catalog, SATURDAY).stops.find(
            (stop) => !inside.includes(stop),
        )!;
        const edited = run(
            { type: "suggest", stopIds: ids, routeIds: allRouteIds },
            { type: "stops", ids: [excluded], excluded: true },
            {
                type: "stops",
                ids: [...addedIds, outside.id],
                excluded: false,
            },
        );
        const again = listed(edited);
        expect(again.kept).toBe(5);
        expect(again.ids).toHaveLength(95);
        expect(again.ids).not.toContain(excluded);
        expect(again.ids.filter((id) => addedIds.includes(id))).toEqual([]);
        const used = reduceSetup(catalog, edited, {
            type: "suggest",
            stopIds: again.ids,
            routeIds: again.routeIds,
        });
        const { excludedStopIds } = previewSetup(catalog, used);
        const board = inside
            .map(({ id }) => id)
            .filter((id) => !excludedStopIds.includes(id));
        expect(board.sort()).toEqual([...again.ids, ...addedIds].sort());

        const full = reduceSetup(catalog, edited, {
            type: "stops",
            ids: inside.slice(0, 120).map(({ id }) => id),
            excluded: false,
        });
        expect(plan(full)).toMatchObject({
            ok: false,
            text: expect.stringMatching(/exclude.*make room/i),
        });
    });

    test("can keep to the selected routes and says when none stop here", () => {
        const state = run(
            { type: "noRoutes" },
            { type: "routes", ids: ["15"], on: true },
        );
        const { ids, routeIds } = listed(state, { chosenRoutesOnly: true });
        const served = inside.filter((stop) =>
            stop.alightRouteIds.includes("15"),
        );
        expect(ids.length).toBeGreaterThan(0);
        expect(ids).toHaveLength(Math.min(served.length, 100));
        expect(served.map(({ id }) => id)).toEqual(expect.arrayContaining(ids));
        expect(routeIds).toEqual([]);
        expect(
            plan(run({ type: "noRoutes" }), { chosenRoutesOnly: true }),
        ).toMatchObject({ ok: false, text: expect.stringMatching(/no stops/) });
    });
});

describe("reviewing days of a spaced game", () => {
    const template = everyLine("small", SATURDAY);
    const suggestion = { ...SPACED, limit: 100 };

    test("each date is ready at once with its own list", () => {
        const days = [on(SATURDAY), on(MONDAY)];
        const game = { catalog, template, days, suggestion };
        const first = startReview(game);
        const last = reviewDays(game, first, { type: "next" });
        const approved = approvedDays(last)!;
        expect(approved.map(({ date }) => date)).toEqual([SATURDAY, MONDAY]);
        const [saturday, monday] = approved.map(({ stopIds }) => stopIds!);
        expect(saturday).toHaveLength(100);
        expect(monday).toHaveLength(100);
        expect(new Set(monday)).not.toEqual(new Set(saturday));
    });

    test("a new start or new hours leave a date's list alone", () => {
        const listFor = (startStopId: string | undefined, day: PlayDay) => {
            const { stage } = startReview({
                catalog,
                template: { ...template, startStopId, hidingMinutes: 5 },
                days: [day],
                suggestion,
            });
            if (stage.status !== "ready") throw new Error(stage.status);
            return stage.input.stopIds;
        };
        const list = listFor(undefined, on(SATURDAY));
        expect(listFor(UNION, on(SATURDAY))).toEqual(list);
        expect(listFor(LAKEWOOD, on(SATURDAY, 0, 1))).toEqual(list);
    });

    test("keeps the stops already reviewed for the first date", () => {
        const firstStopIds = spacedStops(
            dayInput(template, on(SATURDAY), suggestion),
        ).slice(10, 30);
        const game = {
            catalog,
            template,
            days: [on(SATURDAY), on(MONDAY)],
            suggestion,
            firstStopIds,
        };
        const state = startReview(game);
        expect(state.at).toBe(1);
        expect(approvedDays(state)?.[0].stopIds).toEqual(firstStopIds);
    });
});
