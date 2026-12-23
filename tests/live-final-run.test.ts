import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import { SMALL_BOUNDARY, starterSetup } from "@/live/board";
import { stopsInside } from "@/live/setup/draft";
import { buildFinalRun } from "@/live/setup/final-run";
import {
    analyzeService,
    reachAt,
    reachedByRun,
    type ServiceQuery,
    type ServiceReport,
} from "@/live/setup/service";
import { tallyReach } from "@/live/setup/service-map";
import {
    describeAddedReach,
    describeReach,
    stopsByReach,
} from "@/live/setup/service-text";
import {
    loadTimetable,
    metersBetween,
    reachableStops,
} from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(
        new URL("../public-live", import.meta.url).pathname + path,
        "utf8",
    );
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        async (url: string) => new Response(readPublic(url)),
    );
});

const EXPECTED_DETOUR = 1.23;
const DEGREES_PER_METER = 180 / (Math.PI * 6_371_008.8);

const stopsAtRunMiles = (miles: Record<string, number>) =>
    Object.entries(miles).map(([id, mile]) => ({
        id,
        lat: 39.7 + ((mile * 1609.344) / EXPECTED_DETOUR) * DEGREES_PER_METER,
        lng: -105,
    }));

describe("a final run", () => {
    test("runs once from a ride's stop, never from the start or another run", () => {
        const finalRun = buildFinalRun(
            stopsAtRunMiles({ ride: 0, near: 0.3999, far: 0.7999 }),
        );
        expect(finalRun(new Map([["ride", 600]]), 30)).toEqual(
            new Map([["near", 600 + 288]]),
        );
        expect(finalRun(new Map(), 30)).toEqual(new Map());
    });

    test("covers up to half a mile in any direction and rounds seconds up", () => {
        const [center, ...others] = stopsAtRunMiles({
            center: 0,
            north: 0.4999,
            south: -0.4999,
            beyond: 0.5001,
            quarter: 0.2501,
        });
        const eastward = (id: string, mile: number) => ({
            ...center,
            id,
            lng:
                center.lng +
                (((mile * 1609.344) / EXPECTED_DETOUR) * DEGREES_PER_METER) /
                    Math.cos((center.lat * Math.PI) / 180),
        });
        const finalRun = buildFinalRun([
            eastward("east", 0.4999),
            ...others,
            eastward("too far east", 0.5001),
            center,
        ]);
        expect(
            Object.fromEntries(finalRun(new Map([["center", 0]]), 30)),
        ).toEqual({
            north: 360,
            south: 360,
            east: 360,
            quarter: 181,
        });
    });

    test("may end at the deadline and not a second later", () => {
        const finalRun = buildFinalRun(
            stopsAtRunMiles({ ride: 0, hide: 0.2499 }),
        );
        const finish = (arrival: number, hidingMinutes: number) =>
            finalRun(new Map([["ride", arrival]]), hidingMinutes).get("hide");
        expect(finish(1620, 30)).toBe(1800);
        expect(finish(1621, 30)).toBeUndefined();
        expect(finish(1621, 60)).toBe(1801);
    });

    test("reports only new finishes, using the earliest possible run", () => {
        const finalRun = buildFinalRun(
            stopsAtRunMiles({
                early: 0,
                hide: 0.3999,
                late: 0.4998,
                next: 0.0999,
            }),
        );
        const rides = new Map([
            ["early", 600],
            ["late", 700],
            ["next", 1500],
            ["not today", 900],
        ]);
        const before = new Map(rides);
        const finishes = finalRun(rides, 30);
        expect(finishes).toEqual(new Map([["hide", 772]]));
        expect(rides).toEqual(before);
    });
});

const DATE = "2026-12-22";
const AT_10_26 = 10 * 60 + 26;
const FEDERAL_AND_70TH = "13751";
const WESTMINSTER = "34549";

async function fromUnionStation(hidingMinutes: number) {
    const day = serviceDay(catalog, DATE);
    const origin = day.stops.find(({ id }) => id === "33727");
    if (!origin) throw new Error("Union Station is missing");
    const timetable = await loadTimetable(catalog, day);
    const ridesAt = (departureMinutes: number, mode?: "bus" | "rail") => {
        const patterns = mode
            ? timetable.patterns.filter(
                  ({ routeId }) =>
                      routeId && catalog.routeById.get(routeId)?.mode === mode,
              )
            : timetable.patterns;
        return reachableStops(
            { ...timetable, patterns },
            { origin, departureMinutes, hidingMinutes },
        );
    };
    const analyze = (query: Partial<ServiceQuery>) => {
        const full = {
            date: DATE,
            startMinute: AT_10_26 - 1,
            endMinute: AT_10_26 + 1,
            boundary: SMALL_BOUNDARY,
            hidingMinutes,
            stopIds: [WESTMINSTER],
            ...query,
            origin,
        };
        return {
            byRide: analyzeService(timetable, full),
            both: profilesOf(
                analyzeService(timetable, {
                    ...full,
                    finalRun: buildFinalRun(day.stops),
                }),
            ),
        };
    };
    return { stops: day.stops, ridesAt, analyze };
}

function profilesOf({ rides, withRuns }: ServiceReport) {
    if (!rides || !withRuns) throw new Error("The report has no final runs");
    return { rides, withRuns };
}

describe("runs after the published RTD schedule", () => {
    test("needs both rail and bus before the run to Bruce Randolph Ave & Franklin St", async () => {
        const { stops, ridesAt } = await fromUnionStation(30);
        const finish = "10947";
        const finalRun = buildFinalRun(stops);
        for (const mode of ["rail", "bus"] as const) {
            const oneMode = ridesAt(AT_10_26, mode);
            expect(finalRun(oneMode, 30).has(finish)).toBe(false);
        }

        const both = ridesAt(AT_10_26);
        expect(both.has(finish)).toBe(false);
        expect(finalRun(both, 30).get(finish)).toBe(19 * 60 + 6);
    });

    test("runs from the Federal bus to Westminster Station at 10:26, but not at 10:25", async () => {
        expect(starterSetup(catalog, "small", DATE).hidingMinutes).toBe(30);
        const { stops, ridesAt, analyze } = await fromUnionStation(30);
        const named = (id: string) => stops.find((stop) => stop.id === id);
        expect(named(FEDERAL_AND_70TH)?.name).toBe("Federal Blvd & W 70th Ave");
        expect(named(WESTMINSTER)).toMatchObject({
            name: "Westminster Station",
            mode: "rail",
        });

        const finalRun = buildFinalRun(stops);
        const rides = ridesAt(AT_10_26);
        expect(rides.get(FEDERAL_AND_70TH)).toBe(26 * 60 + 50);
        expect(rides.has(WESTMINSTER)).toBe(false);
        expect(finalRun(rides, 30).get(WESTMINSTER)).toBe(29 * 60 + 17);
        const earlier = ridesAt(AT_10_26 - 1);
        expect(earlier.get(FEDERAL_AND_70TH)).toBe(27 * 60 + 50);
        expect(finalRun(earlier, 30).has(WESTMINSTER)).toBe(false);

        const { rides: byRide, withRuns } = analyze({}).both;
        expect([...byRide.counts]).toEqual([0, 0]);
        expect([...withRuns.counts]).toEqual([0, 1]);
        expect(reachedByRun(byRide, withRuns, AT_10_26)).toEqual(
            new Set([WESTMINSTER]),
        );
    });

    test.each([
        { hidingMinutes: 30, departures: [600, 615, 626, 641, 659] },
        { hidingMinutes: 60, departures: [626] },
    ])(
        "matches a check of every pair of stops with $hidingMinutes min to hide",
        async ({ hidingMinutes, departures }) => {
            const { stops, ridesAt } = await fromUnionStation(hidingMinutes);
            const finalRun = buildFinalRun(stops);
            for (const departure of departures) {
                const rides = ridesAt(departure);
                const expected = new Map<string, number>();
                const alighting = stops.filter(({ id }) => rides.has(id));
                for (const stop of stops) {
                    if (rides.has(stop.id)) continue;
                    const finishes = alighting.map((from) => {
                        const miles =
                            (metersBetween(from, stop) * EXPECTED_DETOUR) /
                            1609.344;
                        return miles <= 0.5
                            ? rides.get(from.id)! + Math.ceil(miles * 720)
                            : Infinity;
                    });
                    const earliest = Math.min(...finishes);
                    if (earliest <= hidingMinutes * 60)
                        expected.set(stop.id, earliest);
                }
                expect(expected.size).toBeGreaterThan(0);
                expect(finalRun(rides, hidingMinutes)).toEqual(expected);
            }
        },
    );

    test("adds to every departure and leaves the ride profile alone", async () => {
        const { stops, ridesAt, analyze } = await fromUnionStation(30);
        const inside = stopsInside(stops, SMALL_BOUNDARY);
        const { byRide, both } = analyze({
            endMinute: AT_10_26 + 4,
            stopIds: inside.map(({ id }) => id),
        });
        expect(both.rides).toEqual(byRide.rides);
        expect(byRide.withRuns).toBeUndefined();

        const finalRun = buildFinalRun(stops);
        for (let i = 0; i < both.withRuns.counts.length; i++) {
            const minute = both.withRuns.startMinute + i;
            const rides = ridesAt(minute);
            const runOnly = finalRun(rides, 30);
            const reached = inside.filter(
                ({ id }) => rides.has(id) || runOnly.has(id),
            );
            expect(reachAt(both.withRuns, minute).reachedIds).toEqual(
                reached.map(({ id }) => id),
            );
            expect(reachedByRun(both.rides, both.withRuns, minute)).toEqual(
                new Set(
                    reached.flatMap(({ id }) => (rides.has(id) ? [] : [id])),
                ),
            );
        }
    });

    test("lists the stops that need a run apart from the rides", async () => {
        const { stops, analyze } = await fromUnionStation(30);
        const inside = stopsInside(stops, SMALL_BOUNDARY);
        const { rides, withRuns } = analyze({
            stopIds: inside.map(({ id }) => id),
        }).both;
        const groups = (departure: number | null, runOnlyIds?: Set<string>) =>
            stopsByReach(
                inside,
                tallyReach(withRuns, departure),
                runOnlyIds,
            ).map(({ title, items }) => [title, items.length]);
        expect(
            groups(AT_10_26, reachedByRun(rides, withRuns, AT_10_26)),
        ).toEqual([
            ["By ride", 260],
            ["Only with a run", 457],
            ["Missed", 1600],
        ]);
        expect(groups(null).map(([title]) => title)).toEqual([
            "Every time",
            "Sometimes",
            "Never",
        ]);
        expect(describeAddedReach(rides, withRuns, AT_10_26)).toBe(
            "Adds 457 stops leaving at 10:26 AM.",
        );
        expect(describeAddedReach(rides, withRuns, null)).toBe(
            "Adds 429 to 457 stops, depending on the departure.",
        );
        expect(describeAddedReach(rides, rides, null)).toBe(
            "Adds 0 stops at every departure.",
        );
    });
});

test("says when a stop needs a final run", () => {
    const at = { minute: AT_10_26, reached: true, byRun: true };
    expect(describeReach(12, 60, at)).toBe(
        "In reach with a final run, leaving at 10:26 AM. 12 of 60 departures reach it.",
    );
});

test("the worker adds final runs to reach and not to the lines", async () => {
    const scope: { onmessage?: (event: { data: ServiceQuery }) => void } = {};
    vi.stubGlobal("self", scope);
    await import("@/live/setup/service-worker");
    const ask = (origin?: ServiceQuery["origin"]) =>
        new Promise<ServiceReport>((resolve) => {
            Object.assign(scope, {
                postMessage: ({ report }: { report: ServiceReport }) =>
                    resolve(report),
            });
            scope.onmessage?.({
                data: {
                    date: DATE,
                    startMinute: AT_10_26 - 1,
                    endMinute: AT_10_26 + 1,
                    boundary: SMALL_BOUNDARY,
                    hidingMinutes: 30,
                    stopIds: [WESTMINSTER],
                    origin,
                },
            });
        });
    const { stops } = serviceDay(catalog, DATE);
    const report = await ask(stops.find(({ id }) => id === "33727"));
    const { rides, withRuns } = profilesOf(report);
    expect([...rides.hits]).toEqual([0]);
    expect([...withRuns.hits]).toEqual([1]);
    expect(await ask()).not.toHaveProperty("withRuns");
});
