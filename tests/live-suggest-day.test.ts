import { readFileSync } from "node:fs";

import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import {
    createBoard,
    MEDIUM_BOUNDARY,
    type Setup,
    starterSetup,
} from "@/live/board";
import {
    initialSetup,
    previewSetup,
    reduceSetup,
    type SetupAction,
    stopsInside,
} from "@/live/setup/draft";
import { buildFinalRun } from "@/live/setup/final-run";
import {
    planDaySuggestion,
    planSuggestion,
    type SuggestForm,
    suggestForm,
} from "@/live/setup/suggest-request";
import type { SuggestReply, SuggestRequest } from "@/live/setup/suggest-worker";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);
const allRouteIds = catalog.routes.map((route) => route.id);

const MONDAY = "2026-12-21";
const SATURDAY = "2026-12-26";
const NEW_SCHEDULE = "2027-01-04";
const UNION = "33727";
const WEEKDAY_ONLY = "10287";

const template: Setup = {
    ...starterSetup(catalog, "medium", MONDAY),
    routeIds: allRouteIds,
    startStopId: UNION,
};
const nineToFive = (date: string) => ({
    date,
    startMinute: 9 * 60,
    endMinute: 17 * 60,
});
const VARIED = {
    limit: 500,
    start: "varied",
    chosenRoutesOnly: false,
} as const;
const FIXED = { ...VARIED, start: "fixed" } as const;

type DayArgs = Parameters<typeof planDaySuggestion>;

function dayRequest(
    setup: Setup,
    day: DayArgs[2],
    settings: DayArgs[3],
): SuggestRequest {
    const plan = planDaySuggestion(catalog, setup, day, settings);
    if (!plan.ok) throw new Error(plan.text);
    if (plan.method !== "travel") throw new Error("expected a trip search");
    return plan.request;
}

const candidateIds = ({ input }: SuggestRequest) =>
    input.candidates.map(({ id }) => id);
const insideOn = (date: string) =>
    stopsInside(serviceDay(catalog, date).stops, MEDIUM_BOUNDARY);

describe("planDaySuggestion", () => {
    test("searches each date's own stops during its own hours", () => {
        const before = structuredClone(template);
        const evening = { startMinute: 17 * 60, endMinute: 24 * 60 };
        const saturday = dayRequest(template, nineToFive(SATURDAY), VARIED);
        const january = dayRequest(
            template,
            { date: NEW_SCHEDULE, ...evening },
            { ...VARIED, limit: 120 },
        );
        expect(saturday).toMatchObject({
            date: SATURDAY,
            input: {
                boundary: MEDIUM_BOUNDARY,
                hidingMinutes: 60,
                radiusMiles: 0.25,
                limit: 500,
                hours: { startMinute: 540, endMinute: 1020 },
                start: { kind: "varied" },
            },
        });
        expect(january).toMatchObject({
            date: NEW_SCHEDULE,
            input: { limit: 120, hours: evening },
        });
        expect(candidateIds(saturday)).toEqual(
            insideOn(SATURDAY).map(({ id }) => id),
        );
        expect(candidateIds(january)).toEqual(
            insideOn(NEW_SCHEDULE).map(({ id }) => id),
        );
        expect(candidateIds(january)).not.toEqual(candidateIds(saturday));
        expect(template).toEqual(before);
    });

    test("keeps chosen lines that skip one date and leaves out excluded stops", () => {
        const running = (date: string) =>
            new Set(serviceDay(catalog, date).routes.map(({ id }) => id));
        const [monday, january] = [running(MONDAY), running(NEW_SCHEDULE)];
        const ending = allRouteIds.find(
            (id) => monday.has(id) && !january.has(id),
        );
        const starting = allRouteIds.find(
            (id) => !monday.has(id) && january.has(id),
        );
        if (!ending || !starting) throw new Error("expected a line change");
        const chosen = { ...template, routeIds: [ending, starting] };
        for (const [date, routeId] of [
            [MONDAY, ending],
            [NEW_SCHEDULE, starting],
        ]) {
            const served = insideOn(date)
                .filter((stop) => stop.alightRouteIds.includes(routeId))
                .map(({ id }) => id);
            expect(served.length).toBeGreaterThan(1);
            const [excluded, ...rest] = served;
            const request = dayRequest(
                { ...chosen, excludedStopIds: [excluded] },
                nineToFive(date),
                { ...VARIED, chosenRoutesOnly: true },
            );
            expect(candidateIds(request)).toEqual(rest);
        }
    });

    test("leaves the chosen station at the day's first minute", () => {
        const { start } = dayRequest(
            template,
            { date: SATURDAY, startMinute: 0, endMinute: 1 },
            FIXED,
        ).input;
        expect(start).toEqual({
            kind: "fixed",
            stop: serviceDay(catalog, SATURDAY).stops.find(
                ({ id }) => id === UNION,
            ),
            departureMinutes: 0,
        });
    });

    test("says when the chosen station can't be used that day", () => {
        const text = (startStopId: string | undefined, date: string) => {
            const plan = planDaySuggestion(
                catalog,
                { ...template, startStopId },
                nineToFive(date),
                FIXED,
            );
            return plan.ok ? null : plan.text;
        };
        const name = catalog.stops.find(({ id }) => id === WEEKDAY_ONLY)?.name;
        expect(text(WEEKDAY_ONLY, MONDAY)).toBeNull();
        expect(text(WEEKDAY_ONLY, SATURDAY)).toBe(
            `${name} has no service on Dec 26, 2026. Choose another start.`,
        );
        expect(text("removed", SATURDAY)).toBe(
            "The start has no service on Dec 26, 2026. Choose another start.",
        );
        expect(text(undefined, SATURDAY)).toBe("Choose where hiders start.");
    });

    test.each([
        ["a date that isn't real", { date: "2027-02-30" }, {}, /real date/],
        ["a date after the feed", { date: "2027-06-01" }, {}, /schedule here/],
        ["a limit over the guide", {}, { limit: 501 }, /100 to 500/],
        ["a limit under the guide", {}, { limit: 99 }, /100 to 500/],
        ["part of a stop", {}, { limit: 120.5 }, /100 to 500/],
        ["no limit", {}, { limit: NaN }, /100 to 500/],
        ["an empty window", { endMinute: 540 }, {}, /later end time/],
        ["hours past midnight", { endMinute: 1441 }, {}, /later end time/],
        ["hours before midnight", { startMinute: -1 }, {}, /later end time/],
        ["part of a minute", { startMinute: 540.5 }, {}, /later end time/],
        ["no start time", { startMinute: NaN }, {}, /later end time/],
    ])("explains %s", (_, day, settings, text) => {
        expect(
            planDaySuggestion(
                catalog,
                template,
                { ...nineToFive(SATURDAY), ...day },
                { ...VARIED, ...settings },
            ),
        ).toEqual({ ok: false, text: expect.stringMatching(text) });
    });
});

describe("planSuggestion with hours", () => {
    const HOURS = { startMinute: 9 * 60, endMinute: 17 * 60 };
    const run = (...actions: SetupAction[]) =>
        actions.reduce(
            (state, action) => reduceSetup(catalog, state, action),
            initialSetup(catalog, MONDAY),
        );
    function planned(
        state: ReturnType<typeof run>,
        form: Partial<SuggestForm> = {},
        hours: typeof HOURS | undefined = HOURS,
    ) {
        const plan = planSuggestion(
            catalog,
            state,
            { ...suggestForm("medium"), start: "varied", ...form },
            hours,
        );
        if (!plan.ok) throw new Error(plan.text);
        if (plan.method !== "travel") throw new Error("expected a trip search");
        return plan;
    }

    test("asks for the same search as a day added later", () => {
        const state = run(
            { type: "start", id: UNION },
            { type: "stops", ids: ["34110"], excluded: true },
        );
        const setup = previewSetup(catalog, state);
        for (const start of ["varied", "fixed"] as const)
            for (const chosenRoutesOnly of [true, false])
                expect(
                    planned(state, { start, startId: UNION, chosenRoutesOnly })
                        .request,
                ).toEqual(
                    dayRequest(setup, nineToFive(MONDAY), {
                        limit: 500,
                        start,
                        chosenRoutesOnly,
                    }),
                );
    });

    test("leaves at the start of the hours instead of an old form time", () => {
        for (const time of ["", "13:05"])
            expect(
                planned(run(), { start: "fixed", startId: UNION, time }).request
                    .input.start,
            ).toMatchObject({ departureMinutes: 540 });
    });

    test("keeps stops added by hand on the first day", () => {
        const [added, other] = insideOn(MONDAY).map(({ id }) => id);
        const state = run(
            { type: "suggest", stopIds: [other], routeIds: allRouteIds },
            { type: "stops", ids: [added], excluded: false },
        );
        const plan = planned(state);
        expect(plan).toMatchObject({
            kept: 1,
            request: { input: { limit: 499 } },
        });
        expect(candidateIds(plan.request)).toContain(other);
        expect(candidateIds(plan.request)).not.toContain(added);
    });

    test("selects lines that start on a later date", () => {
        const state = run();
        expect(planned(state).routeIds).toEqual(allRouteIds);
        expect(planned(state, { chosenRoutesOnly: true }).routeIds).toEqual([]);

        const january = insideOn(NEW_SCHEDULE);
        const stopsWith = (
            start: "spaced" | "varied",
            hours?: typeof HOURS,
        ) => {
            const plan = planSuggestion(
                catalog,
                state,
                { ...suggestForm("medium"), start },
                hours,
            );
            if (!plan.ok) throw new Error(plan.text);
            const used = reduceSetup(catalog, state, {
                type: "routes",
                ids: plan.routeIds,
                on: true,
            });
            const result = createBoard(catalog, {
                ...previewSetup(catalog, used),
                date: NEW_SCHEDULE,
            });
            if (!result.ok) throw new Error("expected a playable board");
            return result.board.stops.length;
        };
        expect(stopsWith("varied", HOURS)).toBe(january.length);
        expect(stopsWith("varied")).toBeLessThan(january.length);
        expect(stopsWith("spaced", HOURS)).toBe(january.length);
        expect(stopsWith("spaced")).toBe(january.length);
    });
});

describe("the suggestion worker", () => {
    const worker: {
        onmessage?: (event: { data: SuggestRequest }) => void;
        postMessage?: (reply: SuggestReply) => void;
    } = {};
    const requests: string[] = [];

    beforeAll(async () => {
        vi.stubGlobal("self", worker);
        await import("@/live/setup/suggest-worker");
    });
    beforeEach(() => {
        requests.length = 0;
        vi.stubGlobal("fetch", async (url: string) => {
            requests.push(url);
            return new Response(readPublic(url));
        });
    });

    async function suggested(request: SuggestRequest) {
        const reply = await new Promise<SuggestReply>((resolve) => {
            worker.postMessage = resolve;
            worker.onmessage?.({ data: structuredClone(request) });
        });
        if (reply === "unavailable") throw new Error(reply);
        return reply;
    }
    const services = () =>
        requests
            .flatMap((url) => /service-(.*)\.json$/.exec(url)?.[1] ?? [])
            .sort();

    test("rides Friday's last trips from midnight on Saturday", async () => {
        const night = { date: "2026-12-19", startMinute: 0, endMinute: 60 };
        const { ids, samples } = await suggested(
            dayRequest(template, night, { ...FIXED, limit: 100 }),
        );
        expect(services()).toEqual(["FR", "SA", "WK"]);
        const lastTrips = reachableStops(
            await loadTimetable(catalog, serviceDay(catalog, "2026-12-18")),
            {
                origin: { lat: 39.754338, lng: -105.00214 },
                departureMinutes: 24 * 60,
                hidingMinutes: 60,
            },
        );
        const saturday = serviceDay(catalog, night.date).stops;
        const runOnly = buildFinalRun(saturday)(lastTrips, 60);
        expect(ids).toHaveLength(100);
        expect(
            ids.filter((id) => !lastTrips.has(id) && !runOnly.has(id)),
        ).toEqual([]);
        expect(ids.some((id) => lastTrips.has(id))).toBe(true);
        expect(samples).toMatchObject([
            { departureMinutes: 0, reachedCount: 100 },
        ]);
    });

    test.each([
        [
            "varied starts until midnight",
            VARIED,
            23 * 60,
            24 * 60,
            ["SA", "SU"],
        ],
        ["a start in the last minute", FIXED, 1439, 1440, ["SA", "SU"]],
        ["varied starts by day", VARIED, 9 * 60, 17 * 60, ["SA"]],
        ["a morning start in a long day", FIXED, 9 * 60, 24 * 60, ["SA"]],
    ] as const)(
        "loads the services that %s can ride",
        async (_, settings, startMinute, endMinute, expected) => {
            const { ids, samples } = await suggested(
                dayRequest(
                    template,
                    { date: SATURDAY, startMinute, endMinute },
                    settings,
                ),
            );
            expect(services()).toEqual(expected);
            expect(ids.length).toBeGreaterThan(0);
            for (const { departureMinutes } of samples) {
                expect(departureMinutes).toBeGreaterThanOrEqual(startMinute);
                expect(departureMinutes).toBeLessThan(endMinute);
            }
        },
    );

    test("rides any RTD line to reach a stop on the chosen line", async () => {
        const chosen = "73";
        const day = serviceDay(catalog, SATURDAY);
        const union = day.stops.find(({ id }) => id === UNION);
        if (!union) throw new Error("expected Union Station");
        const boardable = day.stops.filter(
            ({ lat, lng }) =>
                Math.abs(lat - union.lat) < 0.005 &&
                Math.abs(lng - union.lng) < 0.006,
        );
        expect(
            boardable.some(({ routeIds }) => routeIds.includes(chosen)),
        ).toBe(false);
        const { ids } = await suggested(
            dayRequest(
                { ...template, routeIds: [chosen] },
                nineToFive(SATURDAY),
                { ...FIXED, chosenRoutesOnly: true },
            ),
        );
        expect(ids.length).toBeGreaterThan(0);
        const byId = new Map(day.stops.map((stop) => [stop.id, stop]));
        expect(
            ids.filter((id) => !byId.get(id)?.alightRouteIds.includes(chosen)),
        ).toEqual([]);
    });
});
