import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
    MAX_RING_POINTS,
    type Point,
    ringAreaSqMi,
    ringContains,
    ringProblem,
    type Size,
    SIZE_GUIDANCE,
    STARTER_BOUNDARIES,
} from "@/live/board";
import { type EditableBorder, traceBorder } from "@/live/setup/border";
import { buildFinalRun } from "@/live/setup/final-run";
import { type BorderInput, proposeBorder } from "@/live/setup/propose-border";
import {
    loadSnapRoads,
    metersBetween,
    project,
    type Road,
} from "@/live/setup/roads";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

type Stop = BorderInput["stops"][number];
type Place = BorderInput["start"];

const MILE = 1609.344;
const METERS = 111_195.08;
const START: Place = { lat: 39.75, lng: -105 };
const EAST = METERS * Math.cos((START.lat * Math.PI) / 180);

const stop = (east: number, north: number, mode: Stop["mode"] = "bus") => ({
    lat: START.lat + (north * MILE) / METERS,
    lng: START.lng + (east * MILE) / EAST,
    mode,
});
const point = ({ lat, lng }: Place): Point => [lng, lat];
const miles = ([lng, lat]: Point): [east: number, north: number] => [
    ((lng - START.lng) * EAST) / MILE,
    ((lat - START.lat) * METERS) / MILE,
];
const ceiling = (size: Size) => SIZE_GUIDANCE[size].areaSqMi[1];

function noise(seed: number) {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 2 ** 32;
        return state / 2 ** 32;
    };
}

function scattered(
    count: number,
    [west, south, east, north]: [number, number, number, number],
    seed = 1,
): Stop[] {
    const random = noise(seed);
    return Array.from({ length: count }, (_, i) =>
        stop(
            west + random() * (east - west),
            south + random() * (north - south),
            i % 5 ? "bus" : "rail",
        ),
    );
}

function propose(input: Partial<BorderInput> & Pick<BorderInput, "stops">) {
    return proposeBorder({
        size: "medium",
        start: START,
        radiusMiles: 0.25,
        roads: [],
        ...input,
    });
}

function border(proposed: EditableBorder | null): EditableBorder {
    if (!proposed) throw new Error("no border was proposed");
    const { ring, corners } = proposed;
    const traced = traceBorder(corners);
    expect(traced.problem).toBeNull();
    expect(ring).toEqual(traced.ring);
    expect(ringProblem(ring)).toBeNull();
    expect(ring.length).toBeLessThanOrEqual(MAX_RING_POINTS);
    for (const at of ring)
        expect(at).toEqual(at.map((value) => Number(value.toFixed(6))));
    return proposed;
}

/** How far inside the border a place sits, or below zero when it is outside. */
function milesInside({ ring }: EditableBorder, place: Place): number {
    const at = point(place);
    const off = Math.min(
        ...ring.slice(1).map((to, i) => project(at, ring[i], to).meters),
    );
    return (ringContains(ring, at) ? off : -off) / MILE;
}

function expectZonesInside(
    proposed: EditableBorder,
    places: readonly Place[],
    radiusMiles: number,
) {
    for (const place of places)
        expect(milesInside(proposed, place)).toBeGreaterThanOrEqual(
            radiusMiles,
        );
}

const shortestSideMiles = ({ ring }: EditableBorder) =>
    Math.min(...ring.slice(1).map((to, i) => metersBetween(ring[i], to))) /
    MILE;

test("proposes nothing when there is no usable stop", () => {
    expect(propose({ stops: [] })).toBeNull();
    expect(
        propose({
            stops: [
                { lat: Number.NaN, lng: -105, mode: "bus" },
                { lat: 39.7, lng: Number.POSITIVE_INFINITY, mode: "rail" },
                { lat: 120, lng: -105, mode: "bus" },
            ],
        }),
    ).toBeNull();
});

test("wraps the stops, the start and every hiding zone without wasting the empty sides", () => {
    const stops = [
        ...scattered(60, [1, -2, 9, 3]),
        ...scattered(30, [6, 3, 9, 10], 2),
    ];
    const radiusMiles = 0.5;
    const proposed = border(propose({ stops, radiusMiles }));

    expectZonesInside(proposed, [START, ...stops], radiusMiles);
    const area = ringAreaSqMi(proposed.ring);
    expect(area).toBeLessThanOrEqual(ceiling("medium"));
    expect(proposed.ring).not.toEqual(STARTER_BOUNDARIES.medium);

    const reach = Math.max(
        ...stops.map((at) => metersBetween(point(at), point(START)) / MILE),
    );
    expect(area).toBeLessThan(0.4 * Math.PI * reach ** 2);
    const spots = proposed.ring.map(miles);
    const slack = radiusMiles + 1;
    expect(Math.min(...spots.map(([east]) => east))).toBeGreaterThan(-slack);
    expect(Math.max(...spots.map(([east]) => east))).toBeLessThan(9 + slack);
    expect(Math.min(...spots.map(([, north]) => north))).toBeGreaterThan(
        -2 - slack,
    );
    expect(Math.max(...spots.map(([, north]) => north))).toBeLessThan(
        10 + slack,
    );
    expect(spots.some(([east, north]) => east < 5 && north > 6)).toBe(false);

    expect(proposed.corners.length).toBeLessThanOrEqual(16);
    expect(shortestSideMiles(proposed)).toBeGreaterThan(0.5);
    expect(proposed.corners.every(({ roads }) => roads.length === 0)).toBe(
        true,
    );
});

test("follows a diagonal corridor instead of boxing or circling it", () => {
    const stops = Array.from({ length: 14 }, (_, i) =>
        stop(0.7 * i, 0.45 * i + (i % 2 ? 0.1 : -0.1)),
    );
    const proposed = border(propose({ size: "small", stops }));

    expectZonesInside(proposed, [START, ...stops], 0.25);
    const length = Math.hypot(0.7 * 13, 0.45 * 13);
    expect(ringAreaSqMi(proposed.ring)).toBeLessThan(2.5 * length);
    expect(proposed.corners.length).toBeLessThanOrEqual(10);
});

test.each([
    ["small", 2.5, 30],
    ["medium", 9, 90],
] as const)(
    "leaves far outliers out of a %s border to stay within the size guide",
    (size, near, far) => {
        const core = scattered(60, [-near, -near, near, near]);
        const outliers = [
            stop(far, 0, "rail"),
            stop(far, 0, "rail"),
            stop(far, 0.01, "rail"),
            stop(-far, far / 2),
            stop(0.3 * far, -far),
        ];
        const proposed = border(
            propose({ size, stops: [...outliers, ...core] }),
        );

        expect(ringAreaSqMi(proposed.ring)).toBeLessThanOrEqual(ceiling(size));
        expectZonesInside(proposed, [START, ...core], 0.25);
        for (const outlier of outliers)
            expect(milesInside(proposed, outlier)).toBeLessThan(0);
    },
);

test.each(["small", "medium"] as const)(
    "fills most of the %s size guide when the stops spread past it",
    (size) => {
        const side = Math.sqrt(ceiling(size));
        const stops = scattered(500, [-side, -side, side, side]);
        const proposed = border(propose({ size, stops }));

        const area = ringAreaSqMi(proposed.ring);
        expect(area).toBeLessThanOrEqual(ceiling(size));
        expect(area).toBeGreaterThan(0.85 * ceiling(size));
        expectZonesInside(proposed, [START], 0.25);
        const kept = stops.filter((at) => milesInside(proposed, at) >= 0.25);
        expect(kept.length).toBeGreaterThan(stops.length / 6);
    },
);

test("a lone distant stop can extend a sparse list but does not stretch a full one", () => {
    const core = scattered(30, [-1, -1, 1, 1]);
    const remote = stop(12, 0);
    const sparse = border(propose({ size: "small", stops: [core[0], remote] }));
    expectZonesInside(sparse, [START, core[0], remote], 0.25);
    const full = border(propose({ size: "small", stops: [...core, remote] }));
    expectZonesInside(full, core, 0.25);
    expect(milesInside(full, remote)).toBeLessThan(0);
});

test("keeps the start inside when every stop lies to one side", () => {
    const stops = scattered(40, [6, -1, 9, 2]);
    const proposed = border(propose({ size: "small", stops }));

    expectZonesInside(proposed, [START, ...stops], 0.25);
    expect(ringAreaSqMi(proposed.ring)).toBeLessThanOrEqual(ceiling("small"));
});

describe("with awkward stops", () => {
    const repeated = Array.from({ length: 50 }, () => stop(2, 1));
    test.each<[string, Stop[]]>([
        ["one stop at the start", [{ ...START, mode: "rail" }]],
        ["one stop a mile away", [stop(1, 0)]],
        ["two stops", [stop(-2, 0), stop(3, 1)]],
        ["one stop repeated fifty times", repeated],
        [
            "stops on one straight line",
            Array.from({ length: 9 }, (_, i) => stop(i - 2, 0)),
        ],
        [
            "stops on one line through the start",
            Array.from({ length: 9 }, (_, i) => stop(0.5 * i, 0.5 * i)),
        ],
        [
            "two repeated stops in line with the start",
            [...repeated, ...Array.from({ length: 50 }, () => stop(-2, -1))],
        ],
        ["a stop a few feet from the start", [stop(0.001, 0), stop(0, 0.001)]],
    ])("%s still gets a clean outline", (_, stops) => {
        const proposed = border(propose({ size: "small", stops }));

        expectZonesInside(proposed, [START, ...stops], 0.25);
        expect(ringAreaSqMi(proposed.ring)).toBeLessThan(25);
        expect(proposed.corners.length).toBeGreaterThanOrEqual(4);
        expect(proposed.corners.length).toBeLessThanOrEqual(16);
        expect(shortestSideMiles(proposed)).toBeGreaterThan(0.2);
    });

    test("unusable and far-flung coordinates do not distort the outline", () => {
        const stops = scattered(30, [-3, -3, 3, 3]);
        const clean = border(propose({ size: "small", stops }));
        const noisy = border(
            propose({
                size: "small",
                stops: [
                    { lat: Number.NaN, lng: Number.NaN, mode: "bus" },
                    { lat: 0, lng: 0, mode: "bus" },
                    { lat: 61.2, lng: -149.9, mode: "rail" },
                    ...stops,
                    { lat: -39.75, lng: 105, mode: "bus" },
                ],
            }),
        );
        expect(noisy).toEqual(clean);
    });

    test("a hiding radius too wide for the size guide still fits it", () => {
        for (const size of ["small", "medium"] as const) {
            const proposed = border(
                propose({
                    size,
                    radiusMiles: 10,
                    stops: scattered(30, [-4, -4, 4, 4]),
                }),
            );
            expect(ringAreaSqMi(proposed.ring)).toBeLessThanOrEqual(
                ceiling(size),
            );
            expect(milesInside(proposed, START)).toBeGreaterThan(1);
        }
    });
});

test("proposes the same border whatever order the stops arrive in", () => {
    const stops = scattered(200, [-12, -9, 10, 14]);
    const random = noise(7);
    const shuffled = stops
        .map((at) => ({ at, key: random() }))
        .sort((a, b) => a.key - b.key)
        .map(({ at }) => at);
    const first = propose({ size: "small", stops });
    expect(propose({ size: "small", stops })).toEqual(first);
    expect(propose({ size: "small", stops: shuffled })).toEqual(first);
});

describe("with roads", () => {
    const road = (name: string, ...ends: [number, number][]): Road => ({
        kind: "roads",
        name,
        points: ends.map(([east, north]) => {
            const { lat, lng } = stop(east, north);
            return [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
        }),
    });
    const stops = scattered(40, [-2, -2, 2, 2]).concat(
        stop(-2, -2),
        stop(2, -2),
        stop(2, 2),
        stop(-2, 2),
    );

    test("runs the border along nearby centerlines and keeps them on its corners", () => {
        const ringRoad = 2.7;
        const roads = [
            road("South Rd", [-6, -ringRoad], [6, -ringRoad]),
            road("East Rd", [ringRoad, -6], [ringRoad, 6]),
            road("North Rd", [-6, ringRoad], [6, ringRoad]),
            road("West Rd", [-ringRoad, -6], [-ringRoad, 6]),
        ];
        const proposed = border(propose({ size: "small", stops, roads }));

        expectZonesInside(proposed, [START, ...stops], 0.25);
        expect(
            proposed.corners
                .map((corner) =>
                    corner.roads.map((snap) => snap.road.name).sort(),
                )
                .sort(),
        ).toEqual([
            ["East Rd", "North Rd"],
            ["East Rd", "South Rd"],
            ["North Rd", "West Rd"],
            ["South Rd", "West Rd"],
        ]);
        expect(ringAreaSqMi(proposed.ring)).toBeCloseTo((2 * ringRoad) ** 2, 0);
    });

    test("stays a plain outline where no road is near", () => {
        const roads = [road("Far Rd", [-30, 30], [30, 30])];
        const plain = border(propose({ size: "small", stops }));
        const proposed = border(propose({ size: "small", stops, roads }));

        expectZonesInside(proposed, [START, ...stops], 0.25);
        expect(proposed.corners.every((corner) => !corner.roads.length)).toBe(
            true,
        );
        expect(ringAreaSqMi(proposed.ring)).toBeCloseTo(
            ringAreaSqMi(plain.ring),
            0,
        );
    });
});

describe("around Denver's rail stations", () => {
    const read = (path: string) =>
        readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
    const catalog = parseCatalog(JSON.parse(read("/live/denver-transit.json")));
    const stations = serviceDay(catalog, "2027-01-04").stops.filter(
        ({ mode }) => mode === "rail",
    );
    const named = (name: string) => {
        const found = stations.find((station) => station.name === name);
        if (!found) throw new Error(`${name} is missing`);
        return found;
    };

    beforeEach(() => {
        vi.stubGlobal("fetch", async (url: string) => new Response(read(url)));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test("a large zone still leaves room for the first rides out of the airport", async () => {
        const start = named("Denver Airport Station");
        const day = serviceDay(catalog, "2026-12-22");
        const timetable = await loadTimetable(catalog, day);
        const rides = reachableStops(timetable, {
            origin: start,
            departureMinutes: 600,
            hidingMinutes: 30,
        });
        const reached = buildFinalRun(day.stops)(rides, 30);
        const stops = day.stops.filter((stop) => reached.has(stop.id));
        expect(stops.length).toBeGreaterThan(0);
        expect(reached.has(start.id)).toBe(false);
        const proposed = border(
            propose({
                size: "small",
                start,
                stops,
                radiusMiles: 10,
                roads: await loadSnapRoads("roads"),
            }),
        );
        expect(ringAreaSqMi(proposed.ring)).toBeLessThanOrEqual(
            ceiling("small"),
        );
        expectZonesInside(proposed, [start, ...stops], 0);
    });

    test("a medium border holds the whole network on mapped roads", async () => {
        const roads = await loadSnapRoads("roads");
        const start = named("Union Station");
        const input = {
            size: "medium",
            start,
            stops: stations,
            radiusMiles: 0.25,
            roads,
        } as const;
        const proposed = border(proposeBorder(input));

        expectZonesInside(proposed, stations, 0.25);
        const area = ringAreaSqMi(proposed.ring);
        expect(area).toBeLessThanOrEqual(ceiling("medium"));
        expect(area).toBeGreaterThan(ceiling("small"));
        const onRoads = proposed.corners.filter(({ roads }) => roads.length);
        expect(onRoads.length).toBeGreaterThan(proposed.corners.length / 2);
        expect(proposed.corners.length).toBeLessThanOrEqual(40);
        expect(proposeBorder(input)).toEqual(proposed);
    });

    test.each(["small", "medium"] as const)(
        "road snapping keeps a full %s border within the size guide",
        async (size) => {
            const roads = await loadSnapRoads("roads");
            const side = Math.sqrt(ceiling(size));
            for (const seed of [1, 2, 3, 4]) {
                const stops = scattered(300, [-side, -side, side, side], seed);
                const proposed = border(propose({ size, stops, roads }));
                const area = ringAreaSqMi(proposed.ring);
                expect(area).toBeLessThanOrEqual(ceiling(size));
                expect(area).toBeGreaterThan(0.85 * ceiling(size));
                expectZonesInside(proposed, [START], 0.25);
                expect(proposed.corners.some((c) => c.roads.length)).toBe(true);
            }
        },
    );

    test("a small border keeps the stations near the start and leaves the airport out", async () => {
        const roads = await loadSnapRoads("roads");
        const start = named("Union Station");
        const proposed = border(
            proposeBorder({
                size: "small",
                start,
                stops: stations,
                radiusMiles: 0.25,
                roads,
            }),
        );

        const area = ringAreaSqMi(proposed.ring);
        expect(area).toBeLessThanOrEqual(ceiling("small"));
        expect(area).toBeGreaterThan(0.8 * ceiling("small"));
        expect(milesInside(proposed, start)).toBeGreaterThan(1);
        expect(
            milesInside(proposed, named("Denver Airport Station")),
        ).toBeLessThan(0);
        const kept = stations.filter(
            (station) => milesInside(proposed, station) >= 0.25,
        );
        expect(kept.length).toBeGreaterThan(stations.length / 3);
        expect(proposed.corners.some(({ roads }) => roads.length)).toBe(true);
        expect(proposed.corners.length).toBeLessThanOrEqual(40);
    });
});
