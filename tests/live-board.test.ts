import { readFileSync } from "node:fs";

import { lineString, pointToLineDistance } from "@turf/turf";
import { describe, expect, test } from "vitest";

import {
    type Board,
    createBoard,
    MEDIUM_BOUNDARY,
    parseBoard,
    previewBoard,
    type Ring,
    ringAreaSqMi,
    ringContains,
    ringProblem,
    type Setup,
    setupSchema,
    SMALL_BOUNDARY,
    starterSetup,
} from "@/live/board";
import { borderStops } from "@/live/geography";
import { MAX_STOPS, parseCatalog } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const allRouteIds = catalog.routes.map((route) => route.id);
const square: Ring = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
];

function setup(overrides: Partial<Setup> = {}): Setup {
    return { ...starterSetup(catalog, "medium", "2026-12-21"), ...overrides };
}

function codes(input: unknown): string[] {
    return previewBoard(catalog, input).issues.map((issue) => issue.code);
}

function board(overrides: Partial<Setup> = {}): Board {
    const result = createBoard(catalog, setup(overrides));
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.board;
}

describe("boundary geometry", () => {
    test("counts vertices and edges as inside", () => {
        for (const point of square)
            expect(ringContains(square, point)).toBe(true);
        expect(ringContains(square, [0.5, 0])).toBe(true);
        expect(ringContains(square, [1, 0.25])).toBe(true);
        expect(ringContains(square, [0.5, 0.5])).toBe(true);
        expect(ringContains(square, [1.000001, 0.5])).toBe(false);
        expect(ringContains(square, [0.5, -0.000001])).toBe(false);
        const [a, b] = [SMALL_BOUNDARY[3], SMALL_BOUNDARY[4]];
        expect(ringContains(SMALL_BOUNDARY, a)).toBe(true);
        expect(
            ringContains(SMALL_BOUNDARY, [
                (a[0] + b[0]) / 2,
                (a[1] + b[1]) / 2,
            ]),
        ).toBe(true);
    });

    test("respects concave notches", () => {
        const notch: Ring = [
            [0, 0],
            [4, 0],
            [4, 4],
            [2, 1],
            [0, 4],
            [0, 0],
        ];
        expect(ringContains(notch, [2, 0.5])).toBe(true);
        expect(ringContains(notch, [2, 3])).toBe(false);
    });

    test("names every invalid ring", () => {
        expect(ringProblem(square)).toBeNull();
        expect(ringProblem(SMALL_BOUNDARY)).toBeNull();
        expect(ringProblem(MEDIUM_BOUNDARY)).toBeNull();
        expect(ringProblem(square.slice(0, 3))).toBe("tooFewPoints");
        expect(ringProblem(square.slice(0, 4))).toBe("open");
        expect(
            ringProblem([
                [0, 0],
                [1, 0],
                [1, 0],
                [0, 1],
                [0, 0],
            ]),
        ).toBe("repeatedPoint");
        expect(
            ringProblem([
                [0, 0],
                [1, 0],
                [2, 0],
                [0, 0],
            ]),
        ).toBe("selfIntersecting");
        const bowtie: Ring = [
            [0, 0],
            [1, 1],
            [1, 0],
            [0, 1],
            [0, 0],
        ];
        expect(ringProblem(bowtie)).toBe("selfIntersecting");
        const spike: Ring = [
            [0, 0],
            [2, 0],
            [1, 0],
            [1, 1],
            [0, 0],
        ];
        expect(ringProblem(spike)).toBe("selfIntersecting");
        const touching: Ring = [
            [0, 0],
            [4, 0],
            [4, 4],
            [2, 0],
            [0, 4],
            [0, 0],
        ];
        expect(ringProblem(touching)).toBe("selfIntersecting");
    });

    test("measures the starter areas in square miles", () => {
        expect(ringAreaSqMi(SMALL_BOUNDARY)).toBeCloseTo(99.9, 2);
        expect(ringAreaSqMi(MEDIUM_BOUNDARY)).toBeCloseTo(672.31, 2);
    });
});

describe("previewBoard on the real feed", () => {
    test("flags zones touching the border without changing eligibility", () => {
        const { stops, setup } = board();
        const { boundary, radiusMiles } = setup;
        const edge = borderStops(stops, boundary, radiusMiles);
        expect(edge.map((stop) => stop.name)).toEqual([
            "Jefferson CO Government-Golden Station",
        ]);
        expect(borderStops(stops, boundary, 0.04)).toEqual([]);
        expect(stops).toHaveLength(132);
        const site = edge[0];
        const { stops: remaining } = board({ excludedStopIds: [site.id] });
        expect(borderStops(remaining, boundary, radiusMiles)).toEqual([]);
    });

    test("Small leaves room for a 500 m zone around every starter station", () => {
        const small = starterSetup(catalog, "small", "2026-12-26");
        const border = lineString(small.boundary);
        const { stops } = previewBoard(catalog, small);
        expect(stops).toHaveLength(31);
        for (const stop of stops) {
            const clearance = pointToLineDistance(
                [stop.lng, stop.lat],
                border,
                {
                    units: "meters",
                },
            );
            expect(clearance, stop.name).toBeGreaterThanOrEqual(500);
        }
    });

    test("old border holds 62 rail and 5972 bus stops on December 21", () => {
        const preview = previewBoard(catalog, setup({ routeIds: allRouteIds }));
        expect(preview.issues).toEqual([]);
        expect(preview.fit?.counts).toEqual({
            total: 6034,
            rail: 62,
            bus: 5972,
        });
    });

    test("small starter is 31 rail stations, within guidance", () => {
        const small = starterSetup(catalog, "small", "2026-12-21");
        expect(small).toMatchObject({
            hidingMinutes: 30,
            radiusMiles: 0.25,
            excludedStopIds: [],
        });
        expect(
            small.routeIds.every(
                (id) => catalog.routeById.get(id)?.mode === "rail",
            ),
        ).toBe(true);
        const fit = previewBoard(catalog, small).fit;
        expect(fit).toMatchObject({
            counts: { total: 31, rail: 31, bus: 0 },
            area: "within",
            stops: "within",
        });
    });

    test("medium starter adds route 0 and lands in the suggested range", () => {
        const medium = starterSetup(catalog, "medium", "2026-12-21");
        expect(medium).toMatchObject({ hidingMinutes: 60, radiusMiles: 0.25 });
        expect(medium.routeIds).toContain("0");
        const fit = previewBoard(catalog, medium).fit;
        expect(fit?.counts.rail).toBe(62);
        expect(fit).toMatchObject({ area: "within", stops: "within" });
        expect(fit?.counts.total).toBeGreaterThanOrEqual(100);
        expect(fit?.counts.total).toBeLessThanOrEqual(500);
    });

    test("follows holiday and service changes", () => {
        const count = (date: string) =>
            previewBoard(catalog, setup({ date, routeIds: allRouteIds })).stops
                .length;
        expect(count("2026-12-25")).toBe(count("2026-12-27"));
        expect(count("2026-12-25")).toBeLessThan(count("2026-12-24"));
        const rail = (date: string) =>
            starterSetup(catalog, "small", date).routeIds;
        expect(rail("2026-12-21")).toContain("101D");
        expect(rail("2027-01-04")).not.toContain("101D");
        const winter = previewBoard(
            catalog,
            setup({ date: "2027-01-04", routeIds: ["101D"] }),
        );
        expect(winter.inactiveRouteIds).toEqual(["101D"]);
        expect(winter.issues.map((issue) => issue.code)).toEqual(["emptyGame"]);
    });

    test("lists every serving route but filters by chosen drop-off routes", () => {
        const preview = previewBoard(catalog, setup({ routeIds: ["0"] }));
        expect(preview.stops.every((stop) => stop.mode === "bus")).toBe(true);
        expect(preview.stops.some((stop) => stop.routeIds.length > 1)).toBe(
            true,
        );
        const listed = new Set(preview.routes.map((route) => route.id));
        expect(
            preview.stops
                .flatMap((stop) => stop.routeIds)
                .every((id) => listed.has(id)),
        ).toBe(true);
    });

    test("removes individual exclusions", () => {
        const base = previewBoard(catalog, setup());
        const dropped = base.stops[0].id;
        const preview = previewBoard(
            catalog,
            setup({ excludedStopIds: [dropped] }),
        );
        expect(preview.stops).toHaveLength(base.stops.length - 1);
        expect(preview.excludedStops.map((stop) => stop.id)).toEqual([dropped]);
    });

    test("previews an empty game but refuses to create it", () => {
        const preview = previewBoard(catalog, setup({ routeIds: [] }));
        expect(preview.fit?.counts).toEqual({ total: 0, rail: 0, bus: 0 });
        expect(preview.fit?.stops).toBe("below");
        expect(preview.issues.map((issue) => issue.code)).toEqual([
            "emptyGame",
        ]);
        expect(createBoard(catalog, setup({ routeIds: [] }))).toMatchObject({
            ok: false,
        });
    });

    test("does not block an oversized but valid game", () => {
        const preview = previewBoard(
            catalog,
            setup({ size: "small", routeIds: allRouteIds }),
        );
        expect(preview.issues).toEqual([]);
        expect(preview.fit).toMatchObject({ area: "above", stops: "above" });
    });
});

describe("setup validation", () => {
    test("hard-blocks impossible input", () => {
        expect(codes(setup({ date: "2026-02-30" }))).toEqual(["invalidDate"]);
        expect(codes(setup({ date: "2027-04-01" }))).toEqual([
            "dateOutsideFeed",
        ]);
        expect(codes(setup({ feedVersion: "old" }))).toEqual(["staleFeed"]);
        expect(codes(setup({ routeIds: ["nope"] }))).toEqual(["unknownRoute"]);
        expect(codes(setup({ excludedStopIds: ["nope"] }))).toEqual([
            "unknownStop",
        ]);
        expect(
            codes(
                setup({
                    boundary: [
                        [0, 0],
                        [1, 1],
                        [1, 0],
                        [0, 1],
                        [0, 0],
                    ],
                }),
            ),
        ).toEqual(["invalidBoundary"]);
        expect(codes(setup({ boundary: square.slice(0, 4) }))).toEqual([
            "invalidBoundary",
        ]);
        expect(codes(setup({ routeIds: ["0", "0"] }))).toEqual([
            "invalidSetup",
        ]);
        expect(codes({ ...setup(), preview: true })).toEqual(["invalidSetup"]);
    });

    test("bounds hiding minutes and radius", () => {
        for (const hidingMinutes of [1, 180])
            expect(codes(setup({ hidingMinutes }))).toEqual([]);
        for (const hidingMinutes of [0, 181, 1.5]) {
            expect(codes(setup({ hidingMinutes }))).toEqual(["invalidSetup"]);
        }
        expect(codes(setup({ radiusMiles: 1.5 }))).toEqual([]);
        for (const radiusMiles of [0, -0.25, 11, Number.NaN, Infinity]) {
            expect(codes(setup({ radiusMiles }))).toEqual(["invalidSetup"]);
        }
    });

    test("round-trips through JSON", () => {
        const draft = setup();
        expect(setupSchema.parse(JSON.parse(JSON.stringify(draft)))).toEqual(
            draft,
        );
    });
});

describe("start stop", () => {
    const UNION = "33727";
    const BOULDER = "10252";
    const WEEKDAY_ONLY = "10287";

    function published(stopId: string) {
        const stop = catalog.stops.find(({ id }) => id === stopId);
        if (!stop) throw new Error(`no stop ${stopId} in the feed`);
        const { id, name, lat, lng, mode, direction } = stop;
        return { id, name, lat, lng, mode, direction };
    }

    test.each([
        ["on the board", UNION, {}, true],
        ["excluded", UNION, { excludedStopIds: [UNION] }, false],
        ["off the chosen routes", UNION, { routeIds: ["0"] }, false],
        ["outside the border", BOULDER, {}, false],
    ])(
        "freezes a start %s without changing the game",
        (_, startStopId, overrides, eligible) => {
            const without = board(overrides);
            const frozen = board({ ...overrides, startStopId });
            expect(frozen.startStop).toEqual(published(startStopId));
            expect(frozen.setup.startStopId).toBe(startStopId);
            expect(frozen.stops).toEqual(without.stops);
            expect(frozen.routes).toEqual(without.routes);
            expect(frozen.stops.some(({ id }) => id === startStopId)).toBe(
                eligible,
            );
            expect(parseBoard(JSON.parse(JSON.stringify(frozen)))).toEqual(
                frozen,
            );
        },
    );

    test("refuses a start without service that day but still previews the game", () => {
        expect(board({ startStopId: WEEKDAY_ONLY }).startStop?.id).toBe(
            WEEKDAY_ONLY,
        );
        const saturday = setup({ date: "2026-12-26" });
        const open = previewBoard(catalog, saturday);
        for (const startStopId of [WEEKDAY_ONLY, "nope"]) {
            const input = { ...saturday, startStopId };
            const preview = previewBoard(catalog, input);
            expect(preview.issues).toMatchObject([
                { code: "unknownStop", path: "startStopId" },
            ]);
            expect(preview.stops).toEqual(open.stops);
            expect(preview.fit).toEqual(open.fit);
            expect(createBoard(catalog, input)).toEqual({
                ok: false,
                issues: preview.issues,
            });
        }
    });

    test("accepts only a stop id from the host", () => {
        for (const startStopId of ["", null, published(UNION)]) {
            expect(
                createBoard(catalog, { ...setup(), startStopId }),
            ).toMatchObject({
                ok: false,
                issues: [{ code: "invalidSetup", path: "startStopId" }],
            });
        }
        const startStop = published(UNION);
        expect(codes({ ...setup(), startStop })).toEqual(["invalidSetup"]);
    });

    test("rejects a frozen start that disagrees with the setup", () => {
        const plain = board();
        const frozen = board({ startStopId: UNION });
        const { startStop } = frozen;
        for (const tampered of [
            { ...plain, startStop },
            { ...plain, setup: frozen.setup },
            { ...frozen, startStop: published(BOULDER) },
        ]) {
            expect(() => parseBoard(tampered)).toThrow(/start stop/);
        }
        for (const change of [{ routeIds: ["0"] }, { lat: 91 }, { name: "" }]) {
            const changed = { ...startStop, ...change };
            expect(() =>
                parseBoard({ ...frozen, startStop: changed }),
            ).toThrow();
        }
    });

    test("reads and writes games without a start as before", () => {
        expect(JSON.stringify(board())).not.toContain('"startStop');
        const legacy = {
            setup: {
                feedVersion: "RTD-1",
                size: "small",
                date: "2026-12-21",
                boundary: square,
                routeIds: ["A"],
                excludedStopIds: [],
                hidingMinutes: 30,
                radiusMiles: 0.25,
            },
            stops: [
                {
                    id: "1",
                    name: "Main St",
                    lat: 0.5,
                    lng: 0.5,
                    mode: "rail",
                    routeIds: ["A"],
                },
            ],
            routes: [
                { id: "A", code: "A", name: "A Line", mode: "rail", color: "" },
            ],
            feedVersion: "RTD-1",
        };
        expect(parseBoard(legacy)).toStrictEqual(legacy);
    });
});

describe("board", () => {
    test("freezes the resolved stops and routes", () => {
        const frozen = board();
        expect(frozen.feedVersion).toBe(catalog.feedVersion);
        expect(Object.keys(frozen).sort()).toEqual([
            "feedVersion",
            "routes",
            "setup",
            "stops",
        ]);
        expect(Object.keys(frozen.stops[0]).sort()).toEqual(
            expect.arrayContaining([
                "id",
                "lat",
                "lng",
                "mode",
                "name",
                "routeIds",
            ]),
        );
        expect(parseBoard(JSON.parse(JSON.stringify(frozen)))).toEqual(frozen);
    });

    test("rejects tampered boards", () => {
        const frozen = board();
        expect(() => parseBoard({ ...frozen, feedVersion: "other" })).toThrow();
        expect(() => parseBoard({ ...frozen, stops: [] })).toThrow();
        const outside = { ...frozen.stops[0], lat: 41 };
        expect(() => parseBoard({ ...frozen, stops: [outside] })).toThrow(
            /outside/,
        );
        const unlisted = { ...frozen.stops[0], routeIds: ["ghost"] };
        expect(() => parseBoard({ ...frozen, stops: [unlisted] })).toThrow(
            /unlisted/,
        );
        const excluded = {
            ...frozen.setup,
            excludedStopIds: [frozen.stops[0].id],
        };
        expect(() => parseBoard({ ...frozen, setup: excluded })).toThrow(
            /excluded/,
        );
    });

    test("holds every stop in the feed within the 8,000 stop limit", () => {
        const everything: Ring = [
            [-106.5, 39],
            [-104, 39],
            [-104, 40.6],
            [-106.5, 40.6],
            [-106.5, 39],
        ];
        const frozen = board({ boundary: everything, routeIds: allRouteIds });
        expect(frozen.stops).toHaveLength(serviceStops("2026-12-21"));
        expect(frozen.stops.length).toBeLessThanOrEqual(MAX_STOPS);
        const json = JSON.stringify(frozen);
        expect(json.length).toBeLessThan(1_500_000);
        expect(parseBoard(JSON.parse(json)).stops).toHaveLength(
            frozen.stops.length,
        );
        const padded = Array.from({ length: MAX_STOPS + 1 }, (_, i) => ({
            ...frozen.stops[0],
            id: `x${i}`,
        }));
        expect(() =>
            parseBoard({ ...frozen, stops: padded.slice(0, MAX_STOPS) }),
        ).not.toThrow();
        expect(() => parseBoard({ ...frozen, stops: padded })).toThrow();
    });
});

function serviceStops(date: string): number {
    return previewBoard(
        catalog,
        setup({
            date,
            routeIds: allRouteIds,
            boundary: [
                [-180, -89],
                [180, -89],
                [180, 89],
                [-180, 89],
                [-180, -89],
            ],
        }),
    ).stops.length;
}

describe("worker portability", () => {
    test("imports only zod and pure local modules", () => {
        for (const file of ["transit", "board"]) {
            const source = readFileSync(
                new URL(`../src/live/${file}.ts`, import.meta.url),
                "utf8",
            );
            const imports = [...source.matchAll(/from "([^"]+)"/g)].map(
                (match) => match[1],
            );
            expect(
                imports.every((name) =>
                    [
                        "zod",
                        "@/live/transit",
                        "@/lib/defaultPlayBoundary",
                    ].includes(name),
                ),
            ).toBe(true);
            expect(source).not.toMatch(
                /\b(window|document|localStorage|process|require)\b/,
            );
        }
        const defaults = readFileSync(
            new URL("../src/lib/defaultPlayBoundary.ts", import.meta.url),
            "utf8",
        );
        expect([...defaults.matchAll(/^import (?!type )/gm)]).toEqual([]);
    });
});
