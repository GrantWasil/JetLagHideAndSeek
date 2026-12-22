import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import { MAX_RING_POINTS, type Point, ringProblem } from "@/live/board";
import { closeRing } from "@/live/setup/border";
import type { Road, RoadSnap } from "@/live/setup/roads";

const HIGHWAYS = "/live/denver-highways.json";
const ROADS = "/live/denver-roads.json";
const published = (url: string) =>
    readFileSync(new URL(`../public-live${url}`, import.meta.url), "utf8");

const requests: string[] = [];
let respond: (url: string) => Response;
let roadsModule: typeof import("@/live/setup/roads");

beforeEach(async () => {
    requests.length = 0;
    respond = (url) => new Response(published(url));
    vi.stubGlobal("fetch", async (url: string) => {
        requests.push(url);
        return respond(url);
    });
    vi.resetModules();
    roadsModule = await import("@/live/setup/roads");
});

const LAT = 39.7;
const METERS = 111_195.08;
const spot = (east: number, north: number): Point => [
    Number(
        (-105 + east / (METERS * Math.cos((LAT * Math.PI) / 180))).toFixed(6),
    ),
    Number((LAT + north / METERS).toFixed(6)),
];
const road = (name: string, ...points: [number, number][]): Road => ({
    kind: "roads",
    name,
    points: points.map(([east, north]) => spot(east, north)),
});

function apart(a: Point, b: Point): number {
    const scale = Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
    return METERS * Math.hypot((a[0] - b[0]) * scale, a[1] - b[1]);
}

function snap(roads: readonly Road[], at: Point, zoom = 15): RoadSnap {
    const found = roadsModule.snapToRoad(roads, at, zoom);
    if (!found) throw new Error(`No road near ${at}`);
    return found;
}

function bends(roads: readonly Road[], from: Point, to: Point, zoom = 15) {
    const a = snap(roads, from, zoom);
    const b = snap(roads, to, zoom);
    return roadsModule.roadPath(a, b)?.bends ?? [];
}

describe("loadSnapRoads", () => {
    test("downloads only highways by default and shares them with all roads", async () => {
        const highways = await roadsModule.loadSnapRoads("highways");
        expect(requests).toEqual([HIGHWAYS]);
        const roads = await roadsModule.loadSnapRoads("roads");
        expect(requests).toEqual([HIGHWAYS, ROADS]);
        expect(roads.length).toBeGreaterThan(highways.length);
        highways.forEach((highway, i) => expect(roads[i]).toBe(highway));
        expect(await roadsModule.loadSnapRoads("roads")).toBe(roads);
        expect(requests).toHaveLength(2);
    });

    test("tries again after a failed download and keeps the file that arrived", async () => {
        respond = (url) =>
            url === ROADS
                ? new Response("", { status: 503 })
                : new Response(published(url));
        await expect(roadsModule.loadSnapRoads("roads")).rejects.toThrow("503");
        respond = (url) => new Response(published(url));
        const roads = await roadsModule.loadSnapRoads("roads");
        expect(roads.map(({ name }) => name)).toContain("Alameda Ave");
        expect(requests).toEqual([HIGHWAYS, ROADS, ROADS]);
    });

    test("gives up on a stalled download, then recovers", async () => {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        const limits: number[] = [];
        vi.spyOn(AbortSignal, "timeout").mockImplementation((limit) => {
            limits.push(limit);
            return timeout(5);
        });
        vi.stubGlobal(
            "fetch",
            (_: string, { signal }: RequestInit) =>
                new Promise((_, reject) =>
                    signal?.addEventListener("abort", () =>
                        reject(signal.reason),
                    ),
                ),
        );
        await expect(roadsModule.loadSnapRoads("highways")).rejects.toThrow();
        expect(limits).toEqual([15_000]);
        vi.stubGlobal("fetch", async (url: string) => respond(url));
        expect(await roadsModule.loadSnapRoads("highways")).not.toHaveLength(0);
        vi.restoreAllMocks();
    });

    test.each([
        ["the other file", { kind: "roads" }],
        ["another format", { schema: 2 }],
        ["no roads", { roads: [] }],
        ["half a point", { roads: [["I-25", [-105000000, 39700000, 5]]] }],
        ["a single point", { roads: [["I-25", [-105000000, 39700000]]] }],
        [
            "a point off the map",
            { roads: [["I-25", [-105000000, 39700000, 9000000, 0]]] },
        ],
    ])("rejects %s, then recovers", async (_, change) => {
        const file = JSON.parse(published(HIGHWAYS));
        respond = () => Response.json({ ...file, ...change });
        await expect(roadsModule.loadSnapRoads("highways")).rejects.toThrow();
        respond = (url) => new Response(published(url));
        expect(await roadsModule.loadSnapRoads("highways")).not.toHaveLength(0);
    });
});

describe("snapToRoad", () => {
    const main = road("Main", [0, 0], [1000, 0]);

    test("moves a tap straight across to the line", () => {
        const { road: found, at } = snap([main], spot(400, 30));
        expect(found).toBe(main);
        expect(apart(at, spot(400, 0))).toBeLessThan(0.2);
    });

    test("stops at the end of a road", () => {
        expect(snap([main], spot(1030, 20)).at).toEqual(spot(1000, 0));
        expect(snap([main], spot(-30, 20)).at).toEqual(spot(0, 0));
    });

    test("rounds to the six decimals a border point keeps", () => {
        const { at } = snap([road("Slant", [0, 0], [997, 313])], spot(400, 90));
        expect(at).toEqual(at.map((value) => Number(value.toFixed(6))));
    });

    test("chooses the closest road, and the first one at a shared end", () => {
        const side = road("Side", [0, 60], [1000, 60]);
        expect(snap([main, side], spot(500, 20)).road).toBe(main);
        expect(snap([main, side], spot(500, 40)).road).toBe(side);
        const next = road("Next", [1000, 0], [1000, 900]);
        expect(snap([main, next], spot(1010, -10)).road).toBe(main);
        expect(snap([next, main], spot(1010, -10)).road).toBe(next);
    });

    test("a highway wins a tie with a city road in either order", () => {
        const freeway: Road = { ...main, kind: "highways" };
        const cross = road("Colfax", [500, -500], [500, 500]);
        for (const pair of [
            [cross, freeway],
            [freeway, cross],
        ]) {
            expect(snap(pair, spot(500, 0)).road).toBe(freeway);
            expect(snap(pair, spot(500, 12)).road).toBe(cross);
        }
    });

    test("reaches about 14 pixels, up to 500 meters", () => {
        const reaches = (meters: number, zoom: number) =>
            roadsModule.snapToRoad([main], spot(500, meters), zoom) !== null;
        expect([reaches(50, 15), reaches(53, 15)]).toEqual([true, false]);
        expect([reaches(6, 18), reaches(7, 18)]).toEqual([true, false]);
        expect([reaches(495, 9), reaches(505, 9)]).toEqual([true, false]);
    });
});

describe("roadPath", () => {
    const zigzag = road("Zigzag", [0, 0], [300, 0], [600, 200], [900, 200]);

    test("lists the vertices between two points in travel order", () => {
        const [, b, c] = zigzag.points;
        expect(bends([zigzag], spot(100, 0), spot(800, 200))).toEqual([b, c]);
        expect(bends([zigzag], spot(800, 200), spot(100, 0))).toEqual([c, b]);
        expect(bends([zigzag], spot(100, 0), spot(500, 133))).toEqual([b]);
    });

    test("never repeats a snapped point that sits on or beside a vertex", () => {
        const [a, b, c, d] = zigzag.points;
        expect(bends([zigzag], a, d)).toEqual([b, c]);
        expect(bends([zigzag], b, d)).toEqual([c]);
        expect(bends([zigzag], d, b)).toEqual([c]);
        expect(bends([zigzag], spot(299.6, 0), d)).toEqual([c]);
    });

    test("adds nothing on a straight stretch or between close points", () => {
        const straight = road("Straight", [0, 0], [400, 0.4], [1000, 0]);
        expect(bends([straight], spot(50, 0), spot(950, 0))).toEqual([]);
        expect(bends([zigzag], spot(350, 33), spot(550, 167))).toEqual([]);
        expect(bends([zigzag], spot(299, 0), spot(301, 1))).toEqual([]);
        expect(bends([zigzag], spot(100, 0), spot(100, 0))).toEqual([]);
    });

    test("keeps a gentle curve", () => {
        const gentle = road("Gentle", [0, 0], [500, 12], [1000, 0]);
        expect(bends([gentle], spot(0, 0), spot(1000, 0))).toEqual([
            gentle.points[1],
        ]);
    });

    test("does not follow one road onto another where they meet", () => {
        const [, junction] = zigzag.points;
        const branch = road("Branch", [300, 0], [300, -300], [600, -600]);
        const roads = [zigzag, branch];
        expect(bends(roads, spot(100, 0), spot(500, -500))).toEqual([]);
        expect(bends(roads, spot(100, 0), junction)).toEqual([]);
        expect(bends(roads, junction, spot(800, 200))).toEqual([
            zigzag.points[2],
        ]);
        const twin: Road = { ...zigzag };
        expect(
            roadsModule.roadPath(
                snap([zigzag], spot(100, 0)),
                snap([twin], spot(800, 200)),
            ),
        ).toBeNull();
    });

    test("takes a straight edge instead of nearly circling a loop", () => {
        const circle = Array.from({ length: 25 }, (_, i): [number, number] => [
            500 * Math.cos((i * Math.PI) / 12),
            500 * Math.sin((i * Math.PI) / 12),
        ]);
        const loop = road("Loop", ...circle);
        expect(loop.points[0]).toEqual(loop.points[24]);
        expect(bends([loop], loop.points[1], loop.points[13])).toEqual(
            loop.points.slice(2, 13),
        );
        expect(bends([loop], loop.points[1], loop.points[23])).toEqual([]);
    });
});

describe("Denver roads", () => {
    function bulge(from: Point, to: Point, points: Point[]): number {
        const scale = Math.cos((LAT * Math.PI) / 180);
        const [dx, dy] = [(to[0] - from[0]) * scale, to[1] - from[1]];
        return Math.max(
            ...points.map(
                (p) =>
                    (METERS *
                        Math.abs(
                            (p[0] - from[0]) * scale * dy -
                                (p[1] - from[1]) * dx,
                        )) /
                    Math.hypot(dx, dy),
            ),
        );
    }

    const BROADWAY_EXIT: Point = [-104.988, 39.701];
    const SIXTH_AVENUE_EXIT: Point = [-105.014, 39.73];

    test("the tight bend on CO 74 still follows the highway", async () => {
        const highways = await roadsModule.loadSnapRoads("highways");
        const a = snap(highways, [-105.284798, 39.662801]);
        const b = snap(highways, [-105.283206, 39.663601]);
        expect(a.road.name).toBe("CO 74");
        expect(apart(a.at, b.at)).toBeCloseTo(163, 0);
        expect(roadsModule.roadPath(a, b)?.meters).toBeCloseTo(604, 0);
    });

    test("I-25 curves between Broadway and 6th Avenue", async () => {
        const highways = await roadsModule.loadSnapRoads("highways");
        const from = snap(highways, BROADWAY_EXIT, 14);
        const to = snap(highways, SIXTH_AVENUE_EXIT, 14);
        expect([from.road.name, to.road.name]).toEqual(["I-25", "I-25"]);
        const curve = roadsModule.roadPath(from, to)?.bends ?? [];
        expect(bulge(from.at, to.at, curve)).toBeGreaterThan(250);
        expect(roadsModule.roadPath(to, from)?.bends).toEqual(
            [...curve].reverse(),
        );
    });

    test("Speer Boulevard follows Cherry Creek, and only with major roads on", async () => {
        const from: Point = [-105.003, 39.748];
        const to: Point = [-104.983, 39.7225];
        const highways = await roadsModule.loadSnapRoads("highways");
        expect(roadsModule.snapToRoad(highways, from, 14)).toBeNull();
        const roads = await roadsModule.loadSnapRoads("roads");
        const [a, b] = [snap(roads, from, 14), snap(roads, to, 14)];
        expect([a.road.name, b.road.name]).toEqual([
            "Speer Blvd",
            "Speer Blvd",
        ]);
        const curve = roadsModule.roadPath(a, b)?.bends ?? [];
        expect(bulge(a.at, b.at, curve)).toBeGreaterThan(150);
    });

    test("Colorado Boulevard stays one straight edge", async () => {
        const highways = await roadsModule.loadSnapRoads("highways");
        const from = snap(highways, [-104.9405, 39.705], 14);
        expect(from.road.name).toBe("CO 2");
        const to = snap(highways, [-104.9405, 39.745], 14);
        expect(to.road).toBe(from.road);
        expect(roadsModule.roadPath(from, to)?.bends).toEqual([]);
    });

    test("a border around the metro on four highways is valid and fits the point limit", async () => {
        const highways = await roadsModule.loadSnapRoads("highways");
        const legs: [string, Point, Point][] = [
            ["CO 93", [-105.2347, 39.9283], [-105.2364, 39.7546]],
            ["C-470", [-105.1957, 39.713], [-104.8705, 39.5553]],
            ["E-470", [-104.8705, 39.5553], [-104.9881, 39.9817]],
            ["Northwest Parkway", [-104.9881, 39.9817], [-105.1255, 39.949]],
        ];
        const corners: Point[] = [];
        for (const [name, start, end] of legs) {
            const highway = highways.filter((each) => each.name === name);
            const [from, to] = [snap(highway, start), snap(highway, end)];
            const path = roadsModule.roadPath(from, to);
            if (!path) throw new Error(`Missing stretch of ${name}`);
            const leg = [from.at, ...path.bends, to.at];
            expect(leg.length).toBeGreaterThan(20);
            const last = corners.at(-1);
            if (last && apart(last, from.at) < 1) leg.shift();
            corners.push(...leg);
        }
        const ring = closeRing(corners);
        expect(ringProblem(ring)).toBeNull();
        expect(ring.length).toBeGreaterThan(400);
        expect(ring.length).toBeLessThanOrEqual(MAX_RING_POINTS);
    });
});
