import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import {
    MAX_RING_POINTS,
    type Point,
    ringAreaSqMi,
    ringContains,
    ringProblem,
} from "@/live/board";
import { type Corners, traceBorder } from "@/live/setup/border";
import type { Magnet } from "@/live/setup/corner";
import {
    loadSnapRoads,
    magnetMeters,
    metersBetween,
    metersPerPixel,
    project,
    type Road,
} from "@/live/setup/roads";
import { sketchBorder } from "@/live/setup/sketch";

const ZOOM = 15;
const LAT = 39.7;
const METERS = 111_195.08;
const EAST = METERS * Math.cos((LAT * Math.PI) / 180);

type Place = [east: number, north: number];

const at = ([east, north]: Place): Point => [
    -105 + east / EAST,
    LAT + north / METERS,
];
const spot = (east: number, north: number): Point => {
    const [lng, lat] = at([east, north]);
    return [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
};
const place = ([lng, lat]: Point): Place => [
    (lng + 105) * EAST,
    (lat - LAT) * METERS,
];
const road = (name: string, ...points: Place[]): Road => ({
    kind: "roads",
    name,
    points: points.map(([east, north]) => spot(east, north)),
});

function noise(seed: number) {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 2 ** 32;
        return state / 2 ** 31 - 1;
    };
}

function drag(
    path: readonly Place[],
    { step = 12, shake = 8, seed = 1 } = {},
): Point[] {
    const jitter = noise(seed);
    const samples: Point[] = [];
    let gone = 0;
    for (let i = 0; i < path.length - 1; i++) {
        const [a, b] = [path[i], path[i + 1]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const [x, y] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        for (let done = 0; done < length; done += step) {
            const off =
                shake * (0.8 * Math.sin((gone + done) / 45) + 0.2 * jitter());
            samples.push(
                at([a[0] + x * done - y * off, a[1] + y * done + x * off]),
            );
        }
        gone += length;
    }
    return samples;
}

function strayed(point: Point, line: readonly Point[]): number {
    return Math.min(
        ...line.map(
            (from, i) =>
                project(point, from, line[(i + 1) % line.length]).meters,
        ),
    );
}

function border(result: ReturnType<typeof sketchBorder>): Corners {
    if (typeof result === "string") throw new Error(result);
    const { ring, problem } = traceBorder(result);
    expect(problem).toBeNull();
    expect(ringProblem(ring)).toBeNull();
    expect(ring.length).toBeLessThanOrEqual(MAX_RING_POINTS);
    for (const point of ring)
        expect(point).toEqual(point.map((value) => Number(value.toFixed(6))));
    return result;
}

const ringOf = (corners: Corners) => traceBorder(corners).ring;
const legsOf = (corners: Corners) => traceBorder(corners).legs;
const names = (corners: Corners) =>
    corners.map(({ roads }) => roads.map((snap) => snap.road.name).sort());
const sorted = (points: readonly Point[]) =>
    [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

function expectCorners(corners: Corners, places: Place[], slack: number) {
    expect(corners).toHaveLength(places.length);
    for (const expected of places) {
        const nearest = Math.min(
            ...corners.map((corner) => metersBetween(corner.at, at(expected))),
        );
        expect(nearest).toBeLessThan(slack);
    }
}

const block: Place[] = [
    [0, 0],
    [2000, 0],
    [2000, 1500],
    [0, 1500],
];
const around = (corners: readonly Place[]): Place[] => [...corners, corners[0]];
const inset = (by: number): Place[] =>
    around([
        [by, by],
        [2000 - by, by],
        [2000 - by, 1500 - by],
        [by, 1500 - by],
    ]);

describe("a stroke drawn by hand", () => {
    test("becomes the corners of the shape, however shaky the line", () => {
        const corners = border(sketchBorder(drag(around(block)), ZOOM, null));
        expectCorners(corners, block, 40);
        expect(names(corners)).toEqual([[], [], [], []]);
    });

    test("puts no corner where the finger happened to start", () => {
        const fromTheSide = drag([
            [900, 0],
            ...around(block).slice(1),
            [900, 0],
        ]);
        expectCorners(border(sketchBorder(fromTheSide, ZOOM, null)), block, 40);
    });

    test("keeps a notch", () => {
        const notched: Place[] = [
            [0, 0],
            [800, 0],
            [800, 400],
            [1200, 400],
            [1200, 0],
            ...block.slice(1),
        ];
        const corners = border(sketchBorder(drag(around(notched)), ZOOM, null));
        expectCorners(corners, notched, 40);
        const ring = ringOf(corners);
        expect(ringContains(ring, at([1000, 200]))).toBe(false);
        expect(ringContains(ring, at([1000, 600]))).toBe(true);
    });

    test("rounds a curve with handles far enough apart to grab", () => {
        const circle = Array.from({ length: 73 }, (_, i): Place => {
            const turn = (i * Math.PI) / 36;
            return [800 * Math.cos(turn), 800 * Math.sin(turn)];
        });
        const corners = border(sketchBorder(drag(circle), ZOOM, null));
        expect(corners.length).toBeGreaterThan(7);
        expect(corners.length).toBeLessThan(24);
        corners.forEach((corner, i) => {
            const next = corners[(i + 1) % corners.length];
            expect(metersBetween(corner.at, next.at)).toBeGreaterThan(
                16 * metersPerPixel(LAT, ZOOM),
            );
            expect(Math.hypot(...place(corner.at))).toBeGreaterThan(770);
            expect(Math.hypot(...place(corner.at))).toBeLessThan(830);
        });
    });

    test("closes an open stroke with a straight edge", () => {
        const open: Place[] = [block[3], block[0], block[1], block[2]];
        expectCorners(border(sketchBorder(drag(open), ZOOM, null)), block, 40);
    });

    test("forgives a stroke that runs past its own start", () => {
        const loop = drag(around(block));
        const across = drag([...around(block), [300, 0]]);
        const alongside = [
            ...loop,
            ...drag(
                [
                    [10, 20],
                    [300, 20],
                ],
                { shake: 2 },
            ),
        ];
        const shut = [...loop, loop[0]];
        for (const stroke of [across, alongside, shut]) {
            const corners = border(sketchBorder(stroke, ZOOM, null));
            expectCorners(corners, block, 40);
        }
    });

    test("ignores a small knot in the line", () => {
        const knot: Place[] = [
            [1000, 0],
            [1010, 8],
            [1000, 16],
            [990, 8],
            [1000, 0],
        ];
        const knotted = [block[0], ...knot, ...around(block).slice(1)];
        const stroke = drag(knotted, { step: 4, shake: 1 });
        expectCorners(border(sketchBorder(stroke, ZOOM, null)), block, 40);
    });

    test("removes a six-pixel loop on a straight edge", () => {
        const knot = Array.from({ length: 25 }, (_, i): Place => {
            const angle = (i * Math.PI) / 12;
            return [1000 + 22 * Math.sin(angle), 22 * (1 - Math.cos(angle))];
        });
        const path = [block[0], ...knot, ...around(block).slice(1)];
        expectCorners(
            border(sketchBorder(path.map(at), ZOOM, null)),
            block,
            40,
        );
    });

    test("preserves a narrow passage when smoothing would cross it", () => {
        const path: Place[] = [
            [0, 0],
            [700, 0],
            [1000, 555],
            [1300, 0],
            [2000, 0],
            [2000, 1200],
            [1300, 1200],
            [1080, 550],
            [1000, 566],
            [920, 550],
            [700, 1200],
            [0, 1200],
        ];
        const { ring } = traceBorder(
            border(sketchBorder(around(path).map(at), ZOOM, null)),
        );
        expect(ringContains(ring, at([1000, 560]))).toBe(true);
    });

    test("refuses a figure eight even when one loop is much smaller", () => {
        const lobe = (radius: number) =>
            Array.from({ length: 61 }, (_, i) => {
                const angle = (i * Math.PI) / 30;
                return at([
                    radius * (1 - Math.cos(angle)),
                    Math.abs(radius) * Math.sin(angle),
                ]);
            });
        const eight = [...lobe(600), ...lobe(-110)];
        for (const path of [eight, eight.toReversed()]) {
            expect(sketchBorder(path, 14, null)).toBe("crossing");
        }
    });

    test("asks for more when there is no shape yet", () => {
        const line = drag([block[0], block[1]]);
        const speck = drag(
            around([
                [0, 0],
                [60, 0],
                [60, 60],
                [0, 60],
            ]),
            { step: 3, shake: 1 },
        );
        const strokes: Point[][] = [
            [],
            [at([0, 0])],
            [at([0, 0]), at([500, 500])],
            Array.from({ length: 40 }, () => at([0, 0])),
            [at([0, 0]), [NaN, NaN], at([500, 500])],
            line,
            [...line, ...line.toReversed()],
            speck,
        ];
        for (const stroke of strokes)
            expect(sketchBorder(stroke, ZOOM, null)).toBe("tooFew");
    });

    test("refuses a stroke that crosses itself", () => {
        const eight: Place[] = [block[0], block[2], block[1], block[3]];
        const scribble: Place[] = [
            [0, 0],
            [2000, 300],
            [0, 600],
            [2000, 900],
            [1000, 1500],
            [1000, -300],
        ];
        for (const path of [eight, scribble]) {
            expect(sketchBorder(drag(around(path)), ZOOM, null)).toBe(
                "crossing",
            );
            expect(sketchBorder(drag(path), ZOOM, null)).toBe("crossing");
        }
    });

    test("judges noise in screen pixels at the zoom it was drawn at", () => {
        const dented: Place[] = [
            [0, 0],
            [900, 0],
            [900, 100],
            [1100, 100],
            [1100, 0],
            ...block.slice(1),
        ];
        const stroke = drag(around(dented), { shake: 2 });
        expectCorners(border(sketchBorder(stroke, 15, null)), dented, 40);
        expectCorners(border(sketchBorder(stroke, 12, null)), block, 150);
    });
});

describe("a stroke drawn beside roads", () => {
    const south = road("South", [-500, 0], [2500, 0]);
    const north = road("North", [-500, 1500], [2500, 1500]);
    const west = road("West", [0, -500], [0, 2000]);
    const east = road("East", [2000, -500], [2000, 2000]);
    const near = (...roads: Road[]): Magnet => ({ roads, zoom: ZOOM });
    const grid = near(south, north, west, east);
    const junctions = block.map(([x, y]) => spot(x, y));
    const places = (corners: Corners) => corners.map((corner) => corner.at);

    test("lands on the roads and turns at their junctions", () => {
        const inside = drag(inset(25), { shake: 10 });
        const strokes = [
            inside,
            inside.toReversed(),
            drag(inset(-25), { shake: 10 }),
            drag([[900, 20], ...inset(20).slice(1), [900, 20]], { shake: 10 }),
        ];
        for (const stroke of strokes) {
            const corners = border(sketchBorder(stroke, ZOOM, grid));
            expect(sorted(places(corners))).toEqual(sorted(junctions));
            for (const roads of names(corners)) expect(roads).toHaveLength(2);
            expect(legsOf(corners).map((leg) => leg.length)).toEqual([
                2, 2, 2, 2,
            ]);
        }
        const [first] = border(sketchBorder(inside, ZOOM, grid));
        expect(first.at).toEqual(spot(2000, 0));
        expect(names([first])).toEqual([["East", "South"]]);
    });

    test("prefers the highway when a street shares its centerline", () => {
        const highway: Road = {
            ...south,
            kind: "highways",
            name: "Interstate",
        };
        for (const magnet of [near(south, highway), near(highway, south)]) {
            const corners = border(sketchBorder(drag(inset(10)), ZOOM, magnet));
            const snaps = corners.flatMap((c) => c.roads);
            expect(snaps.map((s) => s.road)).toEqual([highway, highway]);
        }
    });

    test("uses both roads when two curves meet at both ends", () => {
        const circle = Array.from(
            { length: 41 },
            (_, i): Place => [
                600 * Math.cos((i * Math.PI) / 20),
                600 * Math.sin((i * Math.PI) / 20),
            ],
        );
        const upper = road("Upper", ...circle.slice(0, 21));
        const lower = road("Lower", ...circle.slice(20));
        const corners = border(
            sketchBorder(drag(circle), ZOOM, near(upper, lower)),
        );
        const roads = new Set(
            corners.flatMap((c) => c.roads.map((s) => s.road.name)),
        );
        expect(roads).toEqual(new Set(["Upper", "Lower"]));
        const { ring } = traceBorder(corners);
        expect(ringContains(ring, spot(0, 550))).toBe(true);
        expect(ringContains(ring, spot(0, -550))).toBe(true);
    });

    test("follows the bends of a road it was drawn along", () => {
        const hump = road(
            "Hump",
            [-500, 1500],
            [500, 1500],
            [1000, 1900],
            [1500, 1500],
            [2500, 1500],
        );
        const path: Place[] = [
            [20, 20],
            [1980, 20],
            [1980, 1480],
            [1500, 1480],
            [1000, 1880],
            [500, 1480],
            [20, 1480],
            [20, 20],
        ];
        const corners = border(
            sketchBorder(
                drag(path, { shake: 10 }),
                ZOOM,
                near(south, hump, west, east),
            ),
        );
        expect(sorted(places(corners))).toEqual(sorted(junctions));
        expect(legsOf(corners)).toContainEqual([
            spot(2000, 1500),
            ...hump.points.slice(1, 4).toReversed(),
            spot(0, 1500),
        ]);
    });

    test("leaves a stroke out of the magnet's reach as it was drawn", () => {
        const stroke = drag(inset(90), { shake: 10 });
        const byHand = border(sketchBorder(stroke, ZOOM, null));
        expect(border(sketchBorder(stroke, ZOOM, grid))).toEqual(byHand);
        expect(border(sketchBorder(stroke, ZOOM, near()))).toEqual(byHand);
        const wider = border(sketchBorder(stroke, ZOOM, { ...grid, zoom: 14 }));
        expect(sorted(places(wider))).toEqual(sorted(junctions));
    });

    test("snaps only the side that was drawn along a road", () => {
        const path = around([
            [90, 20],
            [1910, 20],
            [1910, 1410],
            [90, 1410],
        ]);
        const corners = border(
            sketchBorder(drag(path, { shake: 10 }), ZOOM, grid),
        );
        expectCorners(corners, [[90, 0], [1910, 0], ...path.slice(2, 4)], 45);
        for (const corner of corners) {
            const onSouth = place(corner.at)[1] < 100;
            expect(names([corner])).toEqual([onSouth ? ["South"] : []]);
            if (onSouth) expect(corner.at[1]).toBe(spot(0, 0)[1]);
        }
    });

    test("leaves out a loop of road that the stroke cut across", () => {
        const looped = road(
            "South",
            [-500, 0],
            [900, 0],
            [900, -250],
            [1100, -250],
            [1100, 0],
            [2500, 0],
        );
        const corners = border(
            sketchBorder(
                drag(inset(20), { shake: 10 }),
                ZOOM,
                near(looped, north, west, east),
            ),
        );
        const ring = ringOf(corners);
        expect(
            Math.min(...ring.map((point) => place(point)[1])),
        ).toBeGreaterThan(-1);
        expect(ring).not.toContainEqual(looped.points[2]);
        expect(ring).toContainEqual(looped.points[1]);
        expect(ring).toContainEqual(looped.points[4]);
        expect(ring).toContainEqual(spot(0, 0));
        expect(ring).toContainEqual(spot(2000, 0));
    });

    test("steps straight across the mouth of a pocket in the road", () => {
        const pocket = road(
            "South",
            [-500, 0],
            [955, 0],
            [955, -130],
            [1045, -130],
            [1045, 0],
            [2500, 0],
        );
        const corners = border(
            sketchBorder(
                drag(inset(5), { shake: 4 }),
                ZOOM,
                near(pocket, north, west, east),
            ),
        );
        const ring = ringOf(corners);
        expect(
            Math.min(...ring.map((point) => place(point)[1])),
        ).toBeGreaterThan(-1);
        for (const rim of [pocket.points[1], pocket.points[4], ...junctions])
            expect(places(corners)).toContainEqual(rim);
        expect(corners).toHaveLength(7);
    });

    test("does not reach for a junction on the far side of a pocket", () => {
        const pocket = road(
            "South",
            [-500, 0],
            [1900, 0],
            [1900, -160],
            [1950, -160],
            [1950, 0],
            [2500, 0],
        );
        const corners = border(
            sketchBorder(
                drag(inset(5), { shake: 4 }),
                ZOOM,
                near(pocket, north, west, east),
            ),
        );
        const ring = ringOf(corners);
        expect(
            Math.min(...ring.map((point) => place(point)[1])),
        ).toBeGreaterThan(-1);
        expect(places(corners)).toContainEqual(pocket.points[1]);
        expect(places(corners)).not.toContainEqual(spot(2000, 0));
        expect(names(corners)).toContainEqual(["South", "West"]);
        expect(names(corners)).toContainEqual(["East", "North"]);
    });

    test("adds corners to follow a road around a hairpin", () => {
        const hairpin = road(
            "Hairpin",
            [0, 0],
            [1500, 0],
            [1500, 300],
            [0, 300],
        );
        const path: Place[] = [
            [0, 10],
            [1490, 10],
            [1490, 290],
            [0, 290],
        ];
        const corners = border(
            sketchBorder(drag(path, { shake: 6 }), ZOOM, near(hairpin)),
        );
        expect(names(corners)).toEqual(corners.map(() => ["Hairpin"]));
        const ring = ringOf(corners);
        expect(ring).toContainEqual(hairpin.points[1]);
        expect(ring).toContainEqual(hairpin.points[2]);
        expect(ringAreaSqMi(ring)).toBeCloseTo((1500 * 300) / 1609.344 ** 2, 2);
    });

    test("turns where a road stops a few meters short of the one it meets", () => {
        const short = road("West", [0, 10], [0, 2000]);
        const corners = border(
            sketchBorder(
                drag(inset(25), { shake: 10 }),
                ZOOM,
                near(south, north, short, east),
            ),
        );
        expect(corners).toHaveLength(4);
        expect(places(corners)).toContainEqual(spot(0, 10));
        const onSouth = corners.filter((corner) =>
            names([corner])[0].includes("South"),
        );
        expect(sorted(places(onSouth))).toEqual(
            sorted([spot(0, 10), spot(2000, 0)]),
        );
    });

    test("keeps to one line of a street that is mapped once per direction", () => {
        const eastbound = road("South", [-500, 0], [2500, 0]);
        const westbound = road("South", [-500, 30], [2500, 30]);
        for (const twins of [
            [eastbound, westbound],
            [westbound, eastbound],
        ]) {
            const corners = border(
                sketchBorder(
                    drag(inset(10), { shake: 6 }),
                    ZOOM,
                    near(...twins, north, west, east),
                ),
            );
            const lines = corners
                .flatMap(({ roads }) => roads.map((snap) => snap.road))
                .filter(({ name }) => name === "South");
            expect(lines).toHaveLength(2);
            expect(lines.every((line) => line === eastbound)).toBe(true);
            expect(sorted(places(corners))).toEqual(sorted(junctions));
        }
    });

    test("stays hand-drawn where the road would fold the border onto itself", () => {
        const strip = around([
            [0, -30],
            [1500, -30],
            [1500, 30],
            [0, 30],
        ]);
        const stroke = drag(strip, { shake: 3 });
        const corners = border(sketchBorder(stroke, ZOOM, near(south)));
        expect(corners).toEqual(border(sketchBorder(stroke, ZOOM, null)));
    });

    test("stays hand-drawn along roads with more bends than a border can hold", () => {
        const wiggle = (north: number) =>
            road(
                "Wiggle",
                ...Array.from(
                    { length: 2001 },
                    (_, i): Place => [1.5 * i - 500, north + (i % 2 ? 2 : -2)],
                ),
            );
        const stroke = drag(inset(25), { shake: 10 });
        const one = border(
            sketchBorder(stroke, ZOOM, near(wiggle(0), north, west, east)),
        );
        expect(names(one).flat()).not.toContain("Wiggle");
        expect(names(one)).toContainEqual(["East", "North"]);
        expect(names(one)).toContainEqual(["North", "West"]);
        expect(one.length).toBeLessThan(10);
        const two = border(
            sketchBorder(
                stroke,
                ZOOM,
                near(wiggle(0), wiggle(1500), west, east),
            ),
        );
        expect(names(two).filter((roads) => roads.length)).toEqual([
            ["East"],
            ["East"],
            ["West"],
            ["West"],
        ]);
        const short = border(
            sketchBorder(
                drag(around([block[0], [600, 0], [600, 400], [0, 400]]), {
                    shake: 10,
                }),
                ZOOM,
                near(wiggle(0)),
            ),
        );
        expect(names(short).flat()).toContain("Wiggle");
        expect(ringOf(short).length).toBeGreaterThan(250);
    });
});

describe("a stroke drawn on Denver", () => {
    let highways: readonly Road[];
    let roads: readonly Road[];

    beforeAll(async () => {
        vi.stubGlobal(
            "fetch",
            async (url: string) =>
                new Response(
                    readFileSync(
                        new URL(`../public-live${url}`, import.meta.url),
                        "utf8",
                    ),
                ),
        );
        highways = await loadSnapRoads("highways");
        roads = await loadSnapRoads("roads");
    });
    afterAll(() => vi.unstubAllGlobals());

    const trace = (path: readonly Point[], step: number, shake: number) =>
        drag(path.map(place), { step, shake });

    test("a loop on Broadway, Alameda, University and 6th follows those streets", () => {
        const loop: Point[] = [
            [-104.9875, 39.7112],
            [-104.9594, 39.7112],
            [-104.9594, 39.7256],
            [-104.9875, 39.7256],
            [-104.9875, 39.7112],
        ];
        const stroke = trace(loop, 25, 60);
        const corners = border(sketchBorder(stroke, 14, { roads, zoom: 14 }));
        expect(names(corners)).toEqual([
            ["Alameda Ave", "University Blvd"],
            ["University Blvd"],
            ["6th Ave"],
            ["6th Ave", "Broadway"],
            ["Alameda Ave", "Broadway"],
        ]);
        expect(ringAreaSqMi(ringOf(corners))).toBeCloseTo(1.5, 1);
        const drawn = border(sketchBorder(stroke, 14, null));
        expect(
            border(sketchBorder(stroke, 14, { roads: highways, zoom: 14 })),
        ).toEqual(drawn);
        expect(names(drawn).flat()).toEqual([]);
    });

    test("keeps the short freeway connection between US 6 and 6th Avenue", () => {
        const path: Point[] = [
            [-105.025, 39.7255],
            [-104.9405, 39.7255],
            [-104.9405, 39.6785],
            [-105.025, 39.6785],
            [-105.025, 39.7255],
        ];
        const stroke = trace(path, 55, 35);
        const matched = border(sketchBorder(stroke, 13, { roads, zoom: 13 }));
        const turns = names(matched);
        expect(turns).toContainEqual(["6th Avenue Fwy", "US 6"]);
        expect(turns).toContainEqual(["6th Ave", "6th Avenue Fwy"]);
    });

    test("a loop on I-25, I-225 and I-70 curves with the highways", () => {
        const along = (name: string, from: Point, to: Point) => {
            const [line] = highways
                .filter((highway) => highway.name === name)
                .sort((a, b) => b.points.length - a.points.length);
            const index = (near: Point) =>
                line.points.reduce(
                    (best, point, i) =>
                        metersBetween(point, near) <
                        metersBetween(line.points[best], near)
                            ? i
                            : best,
                    0,
                );
            const [start, end] = [index(from), index(to)];
            return start < end
                ? line.points.slice(start, end + 1)
                : line.points.slice(end, start + 1).toReversed();
        };
        const mousetrap: Point = [-104.9875, 39.7797];
        const techCenter: Point = [-104.9, 39.628];
        const aurora: Point = [-104.825, 39.764];
        const path = [
            ...along("I-25", mousetrap, techCenter),
            ...along("I-225", techCenter, aurora),
            ...along("I-70", aurora, mousetrap),
        ];
        for (const zoom of [10, 11, 12]) {
            const pixel = 2 ** (15 - zoom) * 3.7;
            const stroke = trace(path, 4 * pixel, 2.5 * pixel);
            for (const lines of [highways, roads]) {
                const corners = border(
                    sketchBorder(stroke, zoom, { roads: lines, zoom }),
                );
                expect(names(corners)).toEqual([
                    ["I-225", "I-25"],
                    ["I-225", "I-70"],
                    ["I-25", "I-70"],
                ]);
                const ring = ringOf(corners);
                expect(ring.length).toBeGreaterThan(150);
                expect(ringAreaSqMi(ring)).toBeCloseTo(72.7, 0);
            }
        }
    });

    test("any loop drawn anywhere gives a border that fits what was drawn", () => {
        const random = noise(7);
        const pick = (low: number, high: number) =>
            low + ((random() + 1) / 2) * (high - low);
        let snapped = 0;
        for (let round = 0; round < 60; round++) {
            const zoom = 11 + (round % 5);
            const pixel = 2 ** (15 - zoom) * 3.7;
            const center: Place = [pick(-8000, 12000), pick(-9000, 9000)];
            const size = pick(70, 170) * pixel;
            const [lobes, tilt, turns] = [
                Math.round(pick(2, 5)),
                pick(0, 6),
                pick(0.93, 1.12),
            ];
            const steps = Math.round(90 * turns);
            const blob = Array.from({ length: steps + 1 }, (_, i): Place => {
                const turn = (i / 90) * 2 * Math.PI;
                const radius =
                    size *
                    (1 +
                        0.25 * Math.sin(lobes * turn + tilt) +
                        0.08 * Math.sin(7 * turn - tilt));
                return [
                    center[0] + radius * Math.cos(turn),
                    center[1] + radius * Math.sin(turn),
                ];
            });
            const stroke = drag(blob, {
                step: 4 * pixel,
                shake: 2 * pixel,
                seed: round + 1,
            });
            const lines = round % 3 ? roads : highways;
            const corners = border(
                sketchBorder(stroke, zoom, { roads: lines, zoom }),
            );
            const reach = magnetMeters(stroke[0][1], zoom);
            for (const point of ringOf(corners))
                expect(strayed(point, stroke)).toBeLessThan(
                    2 * reach + 3 * pixel,
                );
            const drawn = ringAreaSqMi(
                ringOf(border(sketchBorder(stroke, zoom, null))),
            );
            const area = ringAreaSqMi(ringOf(corners));
            expect(Math.abs(area - drawn) / drawn).toBeLessThan(0.25);
            snapped += corners.filter(({ roads }) => roads.length).length;
        }
        expect(snapped).toBeGreaterThan(60);
    });
});
