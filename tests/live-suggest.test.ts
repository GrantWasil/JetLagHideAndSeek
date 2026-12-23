import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import type { Point, Ring } from "@/live/board";
import {
    type SuggestHours,
    type Suggestion,
    type SuggestionInput,
    suggestStops,
} from "@/live/setup/suggest";
import { type DayStop, parseCatalog, serviceDay } from "@/live/transit";

type Query = Parameters<Parameters<typeof suggestStops>[1]>[0];
type Arrivals = Record<string, number>;

const METERS_PER_DEGREE = 111_195;
const HUB_METERS = 350;

function at(east: number, north: number): Point {
    const lngMeters = METERS_PER_DEGREE * Math.cos((39.7 * Math.PI) / 180);
    return [-105 + east / lngMeters, 39.7 + north / METERS_PER_DEGREE];
}

function box(west: number, south: number, east: number, north: number): Ring {
    return [
        at(west, south),
        at(east, south),
        at(east, north),
        at(west, north),
        at(west, south),
    ];
}

function stop(
    id: string,
    east: number,
    north: number,
    mode: DayStop["mode"] = "bus",
    routeIds = ["15"],
): DayStop {
    const [lng, lat] = at(east, north);
    return {
        id,
        name: id,
        lat,
        lng,
        mode,
        routeIds,
        alightRouteIds: routeIds,
    };
}

const start = stop("start", -5000, 0);
const FIXED = { kind: "fixed", stop: start, departureMinutes: 617 } as const;
const CITY = box(-20_000, -20_000, 20_000, 20_000);

function suggest(
    candidates: DayStop[],
    arrivals: (query: Query) => Arrivals,
    change: Partial<SuggestionInput> = {},
) {
    const queries: Query[] = [];
    const suggestion = suggestStops(
        {
            candidates,
            boundary: CITY,
            radiusMiles: 0.25,
            hidingMinutes: 45,
            limit: 100,
            start: { kind: "varied" },
            ...change,
        },
        (query) => {
            queries.push(query);
            return new Map(Object.entries(arrivals(query)));
        },
    );
    return { ...suggestion, queries };
}

function every(stops: DayStop[], seconds = 600): Arrivals {
    return Object.fromEntries(stops.map(({ id }) => [id, seconds]));
}

function line(count: number, spacing: number): DayStop[] {
    return Array.from({ length: count }, (_, i) =>
        stop(`line-${i}`, (i - count / 2) * spacing, 3000),
    );
}

function reached({ samples }: Suggestion): number[] {
    return samples.map((sample) => sample.reachedCount);
}

const isMorning = ({ departureMinutes }: { departureMinutes: number }) =>
    departureMinutes < 12 * 60 + 30;

describe("fixed start", () => {
    test("times one trip from the chosen stop and minute", () => {
        const stops = [stop("a", 0, 0), stop("b", 2000, 0)];
        const { queries, ...suggestion } = suggest(stops, () => every(stops), {
            start: FIXED,
        });
        expect(queries).toEqual([
            {
                origin: { lat: start.lat, lng: start.lng },
                departureMinutes: 617,
                hidingMinutes: 45,
            },
        ]);
        expect(suggestion).toEqual({
            ids: ["a", "b"],
            reachableCandidateCount: 2,
            samples: [
                { origin: start, departureMinutes: 617, reachedCount: 2 },
            ],
        });
    });

    test("suggests only candidates that the trip reaches", () => {
        const candidates = [
            stop("near", 0, 0),
            stop("late", 2000, 0),
            stop("late-rail", 4000, 0, "rail"),
        ];
        const result = suggest(
            candidates,
            () => ({ near: 600, "not-a-candidate": 60 }),
            { start: FIXED },
        );
        expect(result.ids).toEqual(["near"]);
        expect(result.reachableCandidateCount).toBe(1);
    });

    test.each([617, 1439])(
        "leaving at minute %i favors a reliable stop without admitting a later-only stop",
        (minute) => {
            const stops = [
                stop("quick", 0, 0),
                stop("frequent", 10, 0),
                stop("later", 5000, 0, "rail"),
            ];
            const result = suggest(
                stops,
                ({ departureMinutes }): Arrivals =>
                    departureMinutes === minute
                        ? { quick: 500, frequent: 900 }
                        : { frequent: 900, later: 60 },
                { start: { ...FIXED, departureMinutes: minute }, limit: 1 },
            );
            expect(result.ids).toEqual(["frequent"]);
            expect(result.reachableCandidateCount).toBe(2);
            expect(result.queries).toHaveLength(4);
            expect(result.samples).toEqual([
                { origin: start, departureMinutes: minute, reachedCount: 1 },
            ]);
        },
    );
});

describe("varied starts", () => {
    test("samples a morning and an afternoon trip from 16 separate places", () => {
        const stops = line(80, 400);
        const { queries, samples } = suggest(stops, () => every(stops));
        expect(queries).toHaveLength(32);
        expect(samples).toEqual(
            queries.map(({ origin, departureMinutes }) => ({
                origin: expect.objectContaining(origin),
                departureMinutes,
                reachedCount: 80,
            })),
        );

        const origins = new Map(
            stops.map((place) => [`${place.lat},${place.lng}`, place]),
        );
        const minutes = new Map<DayStop, number[]>();
        for (const { origin, departureMinutes } of queries) {
            const place = origins.get(`${origin.lat},${origin.lng}`);
            if (!place) throw new Error("a trip starts away from a candidate");
            minutes.set(place, [
                ...(minutes.get(place) ?? []),
                departureMinutes,
            ]);
        }
        expect(minutes.size).toBe(16);
        for (const times of minutes.values()) {
            const [morning, afternoon] = times.sort((a, b) => a - b);
            expect(times).toHaveLength(2);
            expect(morning).toBeGreaterThanOrEqual(9 * 60);
            expect(morning).toBeLessThan(12 * 60 + 30);
            expect(afternoon).toBeGreaterThanOrEqual(13 * 60 + 15);
            expect(afternoon).toBeLessThan(17 * 60);
        }
        expect(new Set([...minutes.values()].flat()).size).toBe(32);
    });

    test("starts once from stops that share a corner", () => {
        const stops = [
            stop("east-side", 0, 0),
            stop("west-side", 20, 0),
            stop("next-corner", HUB_METERS - 10, 0),
            stop("elsewhere", 5000, 0),
        ];
        const result = suggest(stops, () => every(stops));
        expect(result.samples).toHaveLength(4);
        expect(new Set(result.samples.map(({ origin }) => origin)).size).toBe(
            2,
        );
    });

    test("starts from rail and from the corner where the most routes connect", () => {
        const stops = line(80, 400);
        const corner = stops[61];
        const startsAtCorner = (
            routeIds: string[],
            mode: DayStop["mode"] = "bus",
        ) => {
            const poles = routeIds.map((route, i) => ({
                ...corner,
                id: `pole-${i}`,
                mode,
                routeIds: [route],
            }));
            return suggest([...stops, ...poles], () => ({})).queries.some(
                ({ origin }) => origin.lng === corner.lng,
            );
        };
        expect(startsAtCorner(["15", "15", "15"])).toBe(false);
        expect(startsAtCorner(["6", "7", "8"])).toBe(true);
        expect(startsAtCorner(["15"], "rail")).toBe(true);
    });

    test("keeps a stop that only one trip reaches and drops one that none do", () => {
        const stops = [
            stop("always", 0, 0),
            stop("mornings", 200, 0),
            stop("never", 100, 100),
        ];
        const result = suggest(
            stops,
            (query): Arrivals =>
                isMorning(query)
                    ? { always: 600, mornings: 600 }
                    : { always: 600 },
        );
        expect(result.ids).toEqual(["always", "mornings"]);
        expect(result.reachableCandidateCount).toBe(2);
        expect(
            result.samples.map((sample) => [
                isMorning(sample),
                sample.reachedCount,
            ]),
        ).toEqual([
            [true, 2],
            [false, 1],
        ]);
    });

    test("counts each of the 32 trips the same way", () => {
        const stops = [
            ...line(80, 400),
            stop("pair-1", 0, -3000),
            stop("pair-2", 0, -3000),
            stop("single", 2000, -3000),
        ];
        const { queries } = suggest(stops, () => every(stops));
        expect(queries).toHaveLength(32);
        for (const only of queries) {
            const result = suggest(
                stops,
                (query): Arrivals =>
                    query.departureMinutes === only.departureMinutes
                        ? { "pair-1": 60, "pair-2": 60, single: 900 }
                        : {},
                { limit: 2 },
            );
            expect(result.ids).toEqual(["pair-1", "single"]);
            expect(result.reachableCandidateCount).toBe(3);
            expect(reached(result)).toEqual(
                queries.map((query) => (query === only ? 2 : 0)),
            );
        }
    });
});

describe("chosen hours", () => {
    const NINE_TO_FIVE = { startMinute: 9 * 60, endMinute: 17 * 60 };
    const stops = line(80, 400);
    const varied = (hours?: SuggestHours) =>
        suggest(stops, () => every(stops), { hours }).samples;
    const minutesOf = (samples: Suggestion["samples"]) =>
        samples.map((sample) => sample.departureMinutes).sort((a, b) => a - b);
    const widestGap = (minutes: number[], from: number, to: number) =>
        Math.max(
            ...[...minutes, to].map((minute, i) =>
                i === 0 ? minute - from : minute - minutes[i - 1],
            ),
        );

    test("tests the usual 16 places early and late in the day's hours", () => {
        const samples = varied(NINE_TO_FIVE);
        const places = new Set(samples.map(({ origin }) => origin.id));
        expect(samples).toHaveLength(32);
        expect(places).toEqual(
            new Set(varied().map(({ origin }) => origin.id)),
        );
        for (const place of places) {
            const [early, late, ...rest] = minutesOf(
                samples.filter(({ origin }) => origin.id === place),
            );
            expect(rest).toEqual([]);
            expect(early).toBeLessThan(13 * 60);
            expect(late).toBeGreaterThanOrEqual(13 * 60);
        }
        const minutes = minutesOf(samples);
        expect(new Set(minutes).size).toBe(32);
        expect(minutes[0]).toBe(9 * 60);
        expect(varied(NINE_TO_FIVE)).toEqual(samples);
    });

    test.each([
        [9 * 60, 10 * 60],
        [10 * 60, 12 * 60],
        [9 * 60, 13 * 60],
        [9 * 60, 17 * 60],
        [6 * 60 + 30, 22 * 60],
        [0, 24 * 60],
    ])(
        "covers minutes %i to %i without following a bus headway",
        (startMinute, endMinute) => {
            const minutes = minutesOf(varied({ startMinute, endMinute }));
            const share = (endMinute - startMinute) / 32;
            expect(minutes[0]).toBeGreaterThanOrEqual(startMinute);
            expect(widestGap(minutes, startMinute, endMinute)).toBeLessThan(
                2 * share,
            );
            for (const headway of [15, 30, 60]) {
                const waits = minutes
                    .map((minute) => minute % headway)
                    .sort((a, b) => a - b);
                expect(widestGap(waits, 0, headway)).toBeLessThan(headway / 3);
            }
        },
    );

    test.each([1, 2, 3, 7, 16, 31, 32, 33])(
        "never repeats a place and minute in a %i-minute window before midnight",
        (length) => {
            const startMinute = 24 * 60 - length;
            const samples = varied({ startMinute, endMinute: 24 * 60 });
            const trials = samples.map(
                ({ origin, departureMinutes }) =>
                    `${origin.id} ${departureMinutes}`,
            );
            expect(new Set(trials).size).toBe(trials.length);
            expect(trials).toHaveLength(length === 1 ? 16 : 32);
            const minutes = minutesOf(samples);
            expect(minutes.every(Number.isInteger)).toBe(true);
            expect(minutes[0]).toBe(startMinute);
            expect(minutes[minutes.length - 1]).toBeLessThan(24 * 60);
            expect(new Set(minutes).size).toBe(Math.min(length, 32));
        },
    );

    test.each([
        ["a full window", 600, 660, [600, 605, 610, 615]],
        ["the last minute left out", 600, 615, [600, 605, 610]],
        ["one minute", 600, 601, [600]],
        ["midnight", 23 * 60 + 53, 24 * 60, [1433, 1438]],
    ])(
        "a fixed start leaves at the first minute and checks later ones inside %s",
        (_, startMinute, endMinute, departures) => {
            const places = [stop("quick", 0, 0), stop("frequent", 10, 0)];
            const { ids, queries, samples } = suggest(
                places,
                ({ departureMinutes }): Arrivals =>
                    departureMinutes === startMinute
                        ? { quick: 500, frequent: 900 }
                        : { frequent: 900 },
                { start: FIXED, hours: { startMinute, endMinute }, limit: 1 },
            );
            expect(queries.map((query) => query.departureMinutes)).toEqual(
                departures,
            );
            expect(samples).toEqual([
                {
                    origin: start,
                    departureMinutes: startMinute,
                    reachedCount: 1,
                },
            ]);
            expect(ids).toEqual([departures.length > 1 ? "frequent" : "quick"]);
        },
    );
});

describe("choosing within the limit", () => {
    test("gives a quiet start a destination before adding more to busy starts", () => {
        const stops = [stop("a", 0, 0), stop("b", 2000, 0), stop("c", 4000, 0)];
        const result = suggest(
            stops,
            (query): Arrivals =>
                query.departureMinutes === 540
                    ? { c: 1000 }
                    : { a: 100, b: 200 },
            { limit: 2 },
        );
        expect(result.ids.sort()).toEqual(["a", "c"]);
        expect(reached(result).sort()).toEqual([1, 1, 1, 1, 1, 1]);
    });

    test("favors a connection for the next round when starts vary", () => {
        const stops = [
            stop("quick", 0, 0),
            stop("connected", 2000, 0, "bus", ["1", "2", "3"]),
        ];
        const times = () => ({ quick: 600, connected: 900 });
        expect(suggest(stops, times, { limit: 1 }).ids).toEqual(["connected"]);
        expect(suggest(stops, times, { limit: 1, start: FIXED }).ids).toEqual([
            "quick",
        ]);
    });

    test("spreads out instead of repeating overlapping zones", () => {
        const corner = Array.from({ length: 10 }, (_, i) =>
            stop(`corner-${i}`, i * 15, 0),
        );
        const spread = [
            stop("z-north", 0, 4000),
            stop("z-south", 0, -4000),
            stop("z-west", -4000, 0),
        ];
        const stops = [...corner, ...spread];
        const result = suggest(
            stops,
            () => ({ ...every(corner, 60), ...every(spread, 2400) }),
            { limit: 4, start: FIXED },
        );
        expect(result.ids).toHaveLength(4);
        expect(result.ids).toEqual(
            expect.arrayContaining(spread.map(({ id }) => id)),
        );
        expect(result.reachableCandidateCount).toBe(13);
        expect(reached(result)).toEqual([4]);
    });

    test("counts the same ground again for a different trip", () => {
        const stops = [
            stop("mornings", 0, 0),
            stop("same-corner", 0, 0),
            stop("elsewhere", 300, 0),
        ];
        const pick = (secondTrip: "morning" | "afternoon") =>
            suggest(
                stops,
                (query): Arrivals => ({
                    ...(isMorning(query) && { mornings: 60, elsewhere: 900 }),
                    ...(isMorning(query) === (secondTrip === "morning") && {
                        "same-corner": 60,
                    }),
                }),
                { limit: 2 },
            ).ids;
        expect(pick("morning")).toEqual(["mornings", "elsewhere"]);
        expect(pick("afternoon")).toEqual(["mornings", "same-corner"]);
    });

    test("prefers a whole zone to one that the border cuts", () => {
        const stops = [stop("a-corner", 5, 5), stop("b-middle", 5000, 5000)];
        const pick = (boundary: Ring) =>
            suggest(stops, () => ({ "a-corner": 60, "b-middle": 2400 }), {
                boundary,
                limit: 1,
                start: FIXED,
            }).ids;
        expect(pick(box(0, 0, 10_000, 10_000))).toEqual(["b-middle"]);
        expect(pick(box(0, 0, 5010, 5010))).toEqual(["a-corner"]);
    });

    test("keeps every reached rail stop before adding buses", () => {
        const rail = [
            stop("rail-1", 0, 0, "rail"),
            stop("rail-2", 30, 0, "rail"),
            stop("rail-missed", 60, 0, "rail"),
        ];
        const buses = line(20, 1000);
        const arrivals = (query: Query): Arrivals => ({
            ...every(buses, 60),
            "rail-1": 2600,
            ...(isMorning(query) && { "rail-2": 2600 }),
        });
        const result = suggest([...buses, ...rail], arrivals, { limit: 5 });
        expect(result.ids.slice(0, 2).sort()).toEqual(["rail-1", "rail-2"]);
        expect(result.ids.filter((id) => id.startsWith("line-"))).toHaveLength(
            3,
        );
    });

    test("spreads the rail stops when they alone pass the limit", () => {
        const stops = [
            stop("rail-1", 0, 0, "rail"),
            stop("rail-2", 20, 0, "rail"),
            stop("rail-3", 40, 0, "rail"),
            stop("rail-4", 9000, 0, "rail"),
            stop("rail-5", -9000, 0, "rail"),
            ...line(20, 1000),
        ];
        const { ids } = suggest(stops, () => every(stops), {
            limit: 3,
            start: FIXED,
        });
        expect(ids.sort()).toEqual([
            expect.stringMatching(/^rail-[123]$/),
            "rail-4",
            "rail-5",
        ]);
    });

    test("fills the list after the zones cover everything", () => {
        const stops = ["d", "c", "b", "a", "e"].map((id, i) =>
            stop(id, 100 * i, 100),
        );
        const { ids } = suggest(
            stops,
            (query): Arrivals => ({
                a: 900,
                b: 900,
                c: 300,
                ...(isMorning(query) && { d: 60, e: 60 }),
            }),
            {
                boundary: box(-500, -500, 500, 500),
                radiusMiles: 10,
                limit: 4,
            },
        );
        expect(ids).toEqual(["c", "a", "b", "d"]);
    });

    test("does not depend on the order of the candidates or arrivals", () => {
        const stops = [
            ...line(30, 150),
            ...line(30, 150).map((twin) => ({ ...twin, id: `${twin.id}-b` })),
            stop("rail-1", 0, 3000, "rail"),
            stop("rail-2", 0, 3000, "rail"),
        ];
        const pick = (candidates: DayStop[]) =>
            suggest(candidates, () => every(candidates), { limit: 12 });
        const expected = pick(stops);
        expect(expected.ids).toHaveLength(12);
        expect(pick([...stops].reverse())).toEqual(expected);
        expect(pick([...stops.slice(25), ...stops.slice(0, 25)])).toEqual(
            expected,
        );
    });
});

describe("unusual games", () => {
    test("returns an empty list when no trip reaches a candidate", () => {
        const stops = [stop("a", 0, 0), stop("b", 2000, 0)];
        const { queries, ...unreached } = suggest(stops, () => ({}));
        expect(queries).toHaveLength(4);
        expect(unreached).toMatchObject({
            ids: [],
            reachableCandidateCount: 0,
        });
        expect(reached(unreached)).toEqual([0, 0, 0, 0]);
        const { queries: none, ...empty } = suggest([], () => ({ a: 60 }));
        expect(none).toEqual([]);
        expect(empty).toEqual({
            ids: [],
            reachableCandidateCount: 0,
            samples: [],
        });
    });

    test("spreads out along a border thinner than any zone", () => {
        const stops = [
            ...[0, 10, 20, 30].map((east) => stop(`mid-${east}`, east, 41)),
            stop("west-end", -6000, 41),
            stop("east-end", 6000, 41),
        ];
        const { ids } = suggest(stops, () => every(stops), {
            boundary: box(-6001, 40, 6001, 42),
            limit: 3,
            start: FIXED,
        });
        expect(ids.sort()).toEqual([
            "east-end",
            expect.stringMatching(/^mid-/),
            "west-end",
        ]);
    });

    test.each([Number.MIN_VALUE, 0.001])(
        "separates neighboring stops with a %d mile radius",
        (radiusMiles) => {
            const stops = [
                stop("a", 0, 0),
                stop("a-twin", 0, 0),
                stop("b", 5, 0),
            ];
            const { ids } = suggest(
                stops,
                () => ({ a: 60, "a-twin": 60, b: 900 }),
                { radiusMiles, limit: 2, start: FIXED },
            );
            expect([...ids].sort()).toEqual(["a", "b"]);
        },
    );

    test.each([0.001, 0.25, 10])(
        "handles every RTD stop and a 1,000-point border at %d miles",
        (radiusMiles) => {
            const catalog = parseCatalog(
                JSON.parse(
                    readFileSync(
                        "public-live/live/denver-transit.json",
                        "utf8",
                    ),
                ),
            );
            const { stops } = serviceDay(catalog, "2026-12-21");
            const boundary = Array.from({ length: 999 }, (_, i): Point => {
                const angle = (i / 999) * 2 * Math.PI;
                const reach = i % 2 === 0 ? 1.2 : 0.9;
                return [
                    -104.95 + reach * Math.cos(angle),
                    39.8 + reach * Math.sin(angle),
                ];
            });
            const arrivals = new Map(stops.map(({ id }) => [id, 600]));
            const started = performance.now();
            const result = suggestStops(
                {
                    candidates: stops,
                    boundary: [...boundary, boundary[0]],
                    radiusMiles,
                    hidingMinutes: 180,
                    limit: 500,
                    start: { kind: "varied" },
                },
                () => arrivals,
            );
            expect(performance.now() - started).toBeLessThan(1500);
            expect(new Set(result.ids).size).toBe(500);
            expect(result.reachableCandidateCount).toBe(stops.length);
            expect(reached(result)).toEqual(Array(32).fill(500));
        },
    );
});
