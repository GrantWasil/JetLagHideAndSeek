import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import {
    MAX_RING_POINTS,
    MEDIUM_BOUNDARY,
    type Point,
    ringProblem,
    SMALL_BOUNDARY,
} from "@/live/board";
import {
    borderFromRing,
    type Editor,
    type EditorAction,
    editorReducer,
    finishEdit,
    startEditor,
    traceBorder,
} from "@/live/setup/border";
import type { Magnet } from "@/live/setup/corner";
import { loadSnapRoads, type Road } from "@/live/setup/roads";

const METERS = 111_195.08;
const EAST = METERS * Math.cos((39.7 * Math.PI) / 180);
const spot = (east: number, north: number): Point => [
    Number((-105 + east / EAST).toFixed(6)),
    Number((39.7 + north / METERS).toFixed(6)),
];
const road = (name: string, ...points: [number, number][]): Road => ({
    kind: "roads",
    name,
    points: points.map(([east, north]) => spot(east, north)),
});
const apart = (a: Point, b: Point) =>
    Math.hypot((a[0] - b[0]) * EAST, (a[1] - b[1]) * METERS);

const near = (...roads: Road[]): Magnet => ({ roads, zoom: 15 });

function run(
    editor: Editor,
    magnet: Magnet | null,
    ...actions: EditorAction[]
) {
    return actions.reduce(
        (current, action) => editorReducer(current, action, magnet),
        editor,
    );
}
function draw(magnet: Magnet | null, ...points: Point[]) {
    return run(
        startEditor("draw", borderFromRing(SMALL_BOUNDARY)),
        magnet,
        ...points.map((at): EditorAction => ({ type: "append", at })),
    );
}
const places = (editor: Editor) => editor.corners.map(({ at }) => at);
const roadNames = (editor: Editor, index: number) =>
    editor.corners[index].roads.map((snap) => snap.road.name);
const legs = (editor: Editor) => traceBorder(editor.corners).legs;
const ringOf = (editor: Editor) => traceBorder(editor.corners).ring;

function save(editor: Editor) {
    const saved = finishEdit(editor);
    if (typeof saved === "string") throw new Error(saved);
    expect(ringProblem(saved.ring)).toBeNull();
    return saved;
}

const finish = (editor: Editor) => save(editor).ring;

const hump = road("Hump", [0, 0], [1000, 0], [1500, 600], [2000, 0], [3000, 0]);
const spur = road("Spur", [2500, 0], [2600, -1000], [2500, -2000]);

describe("snapping a border point", () => {
    test("sticks to a road in reach and stays put elsewhere", () => {
        const editor = draw(near(hump), spot(500, 40), spot(500, -300));
        expect(places(editor)).toEqual([spot(500, 0), spot(500, -300)]);
        expect(roadNames(editor, 0)).toEqual(["Hump"]);
        expect(roadNames(editor, 1)).toEqual([]);
        expect(places(draw(null, spot(500, 40)))).toEqual([spot(500, 40)]);
    });

    test("follows the road between two points, either way", () => {
        const [, a, b, c] = hump.points;
        const forth = draw(near(hump), spot(500, 9), spot(2500, 9));
        expect(legs(forth)[0]).toEqual([spot(500, 0), a, b, c, spot(2500, 0)]);
        const back = draw(near(hump), spot(2500, 9), spot(500, 9));
        expect(legs(back)[0]).toEqual(legs(forth)[0].toReversed());
    });

    test("draws a straight edge between roads that never meet", () => {
        const twin = road("Frontage", [0, 30], [1000, 30], [1500, 640]);
        const later = road("Hump", [3200, 0], [3700, 400], [4200, 0]);
        const roads = near(hump, twin, later);
        for (const to of [spot(1240, 325), spot(4100, 80)]) {
            const editor = draw(roads, spot(500, -5), to);
            expect(editor.corners[1].roads).toHaveLength(1);
            expect(legs(editor)[0]).toHaveLength(2);
        }
    });

    test("stays on one line of a street that is mapped once per direction", () => {
        const [east, west] = [0, 45].map((north) =>
            road("Speer", [0, north], [1000, north], [1500, north + 500]),
        );
        const editor = draw(near(east, west), spot(100, 5), spot(1300, 325));
        expect(editor.corners[1].roads[0].road).toBe(east);
        expect(legs(editor)[0]).toContainEqual(east.points[1]);
        const alone = draw(near(east, west), spot(1300, 325));
        expect(alone.corners[0].roads[0].road).toBe(west);
    });
});

describe("junctions", () => {
    test("a tap beside a junction takes the junction and keeps both curves", () => {
        const roads = near(hump, spur);
        for (const tap of [spot(2520, -30), spot(2470, 5), spot(2500, 0)]) {
            const editor = draw(roads, spot(500, 0), tap, spot(2510, -1900));
            expect(places(editor)[1]).toEqual(spot(2500, 0));
            expect(roadNames(editor, 1)).toEqual(["Hump", "Spur"]);
            expect(legs(editor)[0]).toHaveLength(5);
            expect(legs(editor)[1]).toContainEqual(spur.points[1]);
        }
    });

    test("needs the junction itself to be in reach", () => {
        const editor = draw(
            near(hump, spur),
            spot(500, 0),
            spot(2512, -120),
            spot(2510, -1900),
        );
        expect(roadNames(editor, 1)).toEqual(["Spur"]);
        expect(legs(editor)[0]).toHaveLength(2);
        expect(legs(editor)[1]).toHaveLength(3);
    });

    test("joins a road that is mapped a few meters short of the other", () => {
        const short = road("Short", [2500, -12], [2600, -900], [2500, -2000]);
        const roads = near(hump, short);
        const editor = draw(
            roads,
            spot(500, 0),
            spot(2510, 0),
            spot(2500, -1990),
        );
        expect(roadNames(editor, 1)).toEqual(["Hump", "Short"]);
        expect(legs(editor).map((leg) => leg.length)).toEqual([5, 3, 2]);
        const gap = road("Gap", [2500, -40], [2600, -900], [2500, -2000]);
        const apart = draw(near(hump, gap), spot(500, 0), spot(2500, -20));
        expect(apart.corners[1].roads).toHaveLength(1);
    });

    test("prefers the junction with the road of the corner before it", () => {
        const main = road("Main", [0, 0], [2000, 0]);
        const [first, second] = [1000, 1030].map((east) =>
            road(`Ramp ${east}`, [east, 0], [east + 300, -900], [east, -1800]),
        );
        const roads = near(main, first, second);
        const tap = spot(1025, 5);
        expect(places(draw(roads, tap))[0]).toEqual(spot(1030, 0));
        const editor = draw(roads, spot(1000, -1800), tap);
        expect(places(editor)[1]).toEqual(spot(1000, 0));
        expect(legs(editor)[0]).toContainEqual(first.points[1]);
    });

    test("never moves a corner that is already placed", () => {
        const before = draw(near(hump, spur), spot(500, 0), spot(2440, 0));
        const after = run(before, near(hump, spur), {
            type: "append",
            at: spot(2510, -1900),
        });
        expect(places(after).slice(0, 2)).toEqual(places(before));
        expect(legs(after)[0]).toEqual(legs(before)[0]);
    });
});

describe("moving points", () => {
    const magnet = near(hump, spur);
    const start = draw(
        magnet,
        spot(500, 0),
        spot(2500, 0),
        spot(2510, -1900),
        spot(500, -1500),
    );
    const edit = (editor = start) => startEditor("edit", save(editor));

    test("a dragged corner snaps, detaches out of reach, and undo brings the curve back", () => {
        const before = edit();
        const dragged = run(before, magnet, {
            type: "drag",
            index: 0,
            to: spot(300, 30),
        });
        expect(places(dragged)[0]).toEqual(spot(300, 0));
        expect(legs(dragged)[0]).toHaveLength(5);
        const away = run(
            dragged,
            magnet,
            { type: "drag", index: 0, to: spot(300, -200) },
            { type: "drop" },
        );
        expect(places(away)[0]).toEqual(spot(300, -200));
        expect(legs(away)[0]).toHaveLength(2);
        const undone = run(away, magnet, { type: "undo" });
        expect(ringOf(undone)).toEqual(ringOf(before));
        expect(undone.history).toEqual([]);
    });

    test("Manual keeps the exact spot and frees the corner from its road", () => {
        const moved = run(
            edit(),
            null,
            { type: "drag", index: 0, to: spot(500, 6) },
            { type: "drop" },
        );
        expect(places(moved)[0]).toEqual(spot(500, 6));
        expect(legs(moved)[0]).toHaveLength(2);
        expect(legs(moved)[1]).toEqual(legs(start)[1]);
    });

    test("arrow keys slide along a road and can leave it or a junction", () => {
        const step = (index: number, editor: Editor, x: number, y: number) => {
            const [lng, lat] = editor.corners[index].at;
            const [east, north] = [
                (lng + 105) * EAST + x,
                (lat - 39.7) * METERS + y,
            ];
            return run(editor, magnet, {
                type: "move",
                index,
                to: spot(east, north),
            });
        };
        const along = step(0, edit(), 29, 0);
        expect(apart(places(along)[0], spot(529, 0))).toBeLessThan(0.2);
        expect(roadNames(along, 0)).toEqual(["Hump"]);
        const off = step(0, edit(), 0, 29);
        expect(apart(places(off)[0], spot(500, 29))).toBeLessThan(0.2);
        expect(roadNames(off, 0)).toEqual([]);
        const pastJunction = step(1, edit(), 29, 0);
        expect(apart(places(pastJunction)[1], spot(2529, 0))).toBeLessThan(0.2);
        expect(roadNames(pastJunction, 1)).toEqual(["Hump"]);
    });

    test("a new middle point keeps the curve it lands on, without a magnet too", () => {
        const before = edit();
        const split = run(before, null, { type: "insert", after: 0 });
        expect(split.corners).toHaveLength(5);
        expect(roadNames(split, 1)).toEqual(["Hump"]);
        const [first, second] = legs(split);
        expect([...first.slice(0, -1), ...second.slice(1)]).toEqual(
            legs(before)[0].filter((at) => apart(at, places(split)[1]) > 1),
        );
        const joined = run(split, null, { type: "remove", index: 1 });
        expect(ringOf(joined)).toEqual(ringOf(before));
    });

    test("a middle point never straightens a switchback", () => {
        const switchback = road(
            "Canyon",
            [0, 0],
            [900, 100],
            [100, 200],
            [900, 300],
            [1300, 900],
        );
        const editor = draw(
            near(switchback),
            spot(0, 0),
            spot(1300, 900),
            spot(2000, -800),
        );
        expect(legs(editor)[0]).toHaveLength(5);
        const split = run(startEditor("edit", save(editor)), null, {
            type: "insert",
            after: 0,
        });
        for (const bend of switchback.points)
            expect(ringOf(split)).toContainEqual(bend);
    });

    test("a rejected drop restores the whole curve", () => {
        const before = edit();
        const dropped = run(
            before,
            magnet,
            { type: "drag", index: 0, to: spot(2900, -900) },
            { type: "drop" },
        );
        expect(dropped.note).toBe("movedBack");
        expect(ringOf(dropped)).toEqual(ringOf(before));
        expect(dropped.history).toEqual([]);
    });

    test("undo during a drag forgets that drag", () => {
        const moved = run(
            edit(),
            null,
            { type: "drag", index: 3, to: spot(400, -1600) },
            { type: "drop" },
            { type: "drag", index: 3, to: spot(300, -1700) },
            { type: "undo" },
            { type: "drop" },
        );
        expect(ringOf(moved)).toEqual(ringOf(start));
        expect(moved.history).toEqual([]);
    });
});

describe("finished borders", () => {
    const magnet = near(hump, spur);
    const triangle = [spot(500, 0), spot(1500, -2000), spot(2500, 0)] as const;

    test("the closing edge follows its road into the finished ring", () => {
        const editor = draw(magnet, ...triangle);
        const [, a, b, c] = hump.points;
        expect(legs(editor)[2]).toEqual([spot(2500, 0), c, b, a, spot(500, 0)]);
        expect(finish(editor)).toEqual([
            spot(500, 0),
            spot(1500, -2000),
            spot(2500, 0),
            c,
            b,
            a,
            spot(500, 0),
        ]);
    });

    test("copying an editable border preserves the handles, sharing a ring preserves only its geometry", () => {
        const editor = draw(magnet, ...triangle);
        const saved = save(editor);
        const { ring } = saved;
        const again = startEditor("edit", saved);
        expect(again.corners).toBe(editor.corners);
        expect(finish(again)).toBe(ring);
        const copy = startEditor("edit", structuredClone(saved));
        expect(copy.corners).toEqual(editor.corners);
        expect(finish(copy)).toEqual(ring);
        const shared = startEditor("edit", borderFromRing(ring));
        expect(shared.corners).toHaveLength(6);
        expect(shared.corners.flatMap(({ roads }) => roads)).toEqual([]);
        const reset = run(again, magnet, {
            type: "reset",
            ring: SMALL_BOUNDARY,
        });
        expect(finish(reset)).toEqual(SMALL_BOUNDARY);
        expect(ringOf(run(reset, magnet, { type: "undo" }))).toEqual(ring);
        expect(startEditor("edit", saved).corners).toBe(editor.corners);
    });

    test.each([
        ["Small", SMALL_BOUNDARY],
        ["Medium", MEDIUM_BOUNDARY],
    ])("leaves the %s preset exactly as it was", (_, preset) => {
        expect(finish(startEditor("edit", borderFromRing(preset)))).toEqual(
            preset,
        );
    });

    test("refuses to double back along a road, even on a straight stretch", () => {
        const editor = draw(magnet, spot(100, 0), spot(900, 0), spot(500, 3));
        expect(editor.note).toBe("crossing");
        expect(editor.corners).toHaveLength(2);
        const around = draw(
            magnet,
            spot(100, 0),
            spot(900, 0),
            spot(500, -700),
            spot(400, -2),
        );
        expect(around.note).toBe("crossing");
        expect(around.corners).toHaveLength(3);
    });

    test("notices a line that doubles back a hair off itself", () => {
        const slant = near(road("Slant", [0, 0], [3000, 1117]));
        for (let east = 300; east < 1900; east += 97) {
            const back = spot(east, (east * 1117) / 3000);
            const editor = draw(slant, spot(100, 37), spot(2000, 745), back);
            expect(editor.note).toBe("crossing");
        }
    });

    test("refuses a second point on the same junction", () => {
        const editor = draw(magnet, spot(2500, 0), spot(2480, 10));
        expect(editor.note).toBe("duplicate");
        expect(editor.corners).toHaveLength(1);
    });

    test("counts every bend and the closing edge against the point limit", () => {
        const wiggle = (count: number) =>
            road(
                "Wiggle",
                ...Array.from({ length: count }, (_, i): [number, number] => [
                    i * 20,
                    i % 2 ? 40 : 0,
                ]),
            );
        const fits = wiggle(MAX_RING_POINTS - 2);
        const ends = (line: Road) =>
            [line.points[0], line.points.at(-1)!] as const;
        const [west, east] = ends(fits);
        expect(
            finish(draw(near(fits), west, east, spot(9000, 40000))),
        ).toHaveLength(MAX_RING_POINTS);
        const long = wiggle(MAX_RING_POINTS - 1);
        const [first, last] = ends(long);
        const closing = draw(near(long), first, spot(9000, 40000), last);
        expect(closing.corners).toHaveLength(3);
        expect(finishEdit(closing)).toBe("tooMany");
        const tooLong = wiggle(MAX_RING_POINTS + 5);
        const refused = draw(near(tooLong), ...ends(tooLong));
        expect(refused.note).toBe("tooMany");
        expect(refused.corners).toHaveLength(1);
    });
});

describe("Denver", () => {
    const BROADWAY: Point = [-104.988, 39.701];
    const MOUSETRAP: Point = [-104.989197, 39.780029];
    const WADSWORTH: Point = [-105.082365, 39.785097];
    const modes: Record<string, readonly Road[]> = {};

    beforeAll(async () => {
        vi.stubGlobal(
            "fetch",
            async (url: string) =>
                new Response(
                    readFileSync(
                        new URL(`../public-live${url}`, import.meta.url),
                    ),
                ),
        );
        modes.Highways = await loadSnapRoads("highways");
        modes["Major roads"] = await loadSnapRoads("roads");
    });
    afterAll(() => vi.unstubAllGlobals());

    test.each(["Highways", "Major roads"])(
        "%s keeps I-25 and I-70 through the interchange, whichever way it is drawn",
        (mode) => {
            for (const offset of [-0.0016, -0.0005, 0, 0.0005, 0.0016]) {
                const magnet = { roads: modes[mode], zoom: 13 };
                const tap: Point = [MOUSETRAP[0] + offset, MOUSETRAP[1]];
                const editor = draw(magnet, BROADWAY, tap, WADSWORTH);
                expect(places(editor)[1]).toEqual(MOUSETRAP);
                expect(roadNames(editor, 1).toSorted()).toEqual([
                    "I-25",
                    "I-70",
                ]);
                const [approach, departure] = legs(editor);
                expect(approach.length).toBeGreaterThan(40);
                expect(departure.length).toBeGreaterThan(20);

                const reversed = draw(magnet, WADSWORTH, tap, BROADWAY);
                expect(legs(reversed)[0]).toEqual(departure.toReversed());
                expect(legs(reversed)[1]).toEqual(approach.toReversed());

                const undone = run(editor, magnet, { type: "undo" });
                expect(legs(undone)[0]).toEqual(approach);
                const closed = run(editor, magnet, {
                    type: "append",
                    at: [-105.095, 39.71],
                });
                expect(finish(closed)).toHaveLength(
                    approach.length + departure.length + 1,
                );
            }
        },
    );

    test("the beltway changes names without a gap at I-25", () => {
        const editor = draw(
            { roads: modes.Highways, zoom: 13 },
            [-105.0333, 39.5644],
            [-104.8704, 39.5553],
            [-104.7185, 39.7401],
        );
        expect(roadNames(editor, 1)).toEqual(["C-470", "E-470", "I-25"]);
        expect(legs(editor)[0].length).toBeGreaterThan(20);
        expect(legs(editor)[1].length).toBeGreaterThan(20);
    });
});
