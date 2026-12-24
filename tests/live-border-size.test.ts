import { readFileSync } from "node:fs";

import { expect, test, vi } from "vitest";

import {
    type Point,
    ringAreaSqMi,
    ringContains,
    ringProblem,
    SIZE_GUIDANCE,
    STARTER_BOUNDARIES,
} from "@/live/board";
import { borderFromRing, closeRing, traceBorder } from "@/live/setup/border";
import { fitToGuide } from "@/live/setup/border-size";
import { guideCircle } from "@/live/setup/radius";
import { loadSnapRoads, nearestOn, type Road } from "@/live/setup/roads";
import { sketchBorder } from "@/live/setup/sketch";

const box: Point[] = [
    [-105.02, 39.68],
    [-104.94, 39.68],
    [-104.94, 39.78],
    [-105.02, 39.78],
    [-105.02, 39.68],
];

test.each(["small", "medium"] as const)(
    "resizes a hand-edited %s border to just within the area guide",
    (size) => {
        const target = SIZE_GUIDANCE[size].areaSqMi[1];
        for (const old of [STARTER_BOUNDARIES.medium, box]) {
            const corners = borderFromRing(old).corners;
            const result = fitToGuide(corners, target, null);
            expect(result).toHaveLength(corners.length);
            const { ring, problem } = traceBorder(result!);
            expect(problem).toBeNull();
            expect(ringProblem(ring)).toBeNull();
            expect(ringContains(ring, [-104.98, 39.73])).toBe(true);
            expect(ringAreaSqMi(ring)).toBeLessThanOrEqual(target);
            expect(ringAreaSqMi(ring)).toBeGreaterThan(target - 0.05);
        }
    },
);

test("keeps nearby centerlines when sizing, without crossing the requested area", () => {
    const corners = borderFromRing(box).corners;
    const road: Road = {
        kind: "roads",
        name: "South road",
        points: [
            [-105.3, 39.64],
            [-104.7, 39.64],
        ],
    };
    const sized = fitToGuide(corners, 100, { roads: [road], zoom: 11 });
    expect(sized).toBeDefined();
    const { ring, problem } = traceBorder(sized!);
    expect(problem).toBeNull();
    expect(ringAreaSqMi(ring)).toBeLessThanOrEqual(100);
    expect(ringAreaSqMi(ring)).toBeGreaterThan(99);
    expect(sized!.slice(0, 2).map((c) => c.roads[0]?.road.name)).toEqual([
        "South road",
        "South road",
    ]);
});

test("resizing keeps an edge on its chosen road while it is still in reach and enabled", () => {
    const south: Road = {
        kind: "roads",
        name: "South road",
        points: [
            [-105.3, 39.68],
            [-104.7, 39.68],
        ],
    };
    const parallel: Road = {
        kind: "highways",
        name: "Parallel highway",
        points: [
            [-105.3, 39.677],
            [-104.7, 39.677],
        ],
    };
    const corners = borderFromRing(box).corners.map(({ at }, index) => ({
        at,
        roads: index < 2 ? [nearestOn(south, at)] : [],
    }));
    const target = ringAreaSqMi(box) * 1.1;
    for (const roads of [[south, parallel], [parallel]]) {
        const result = fitToGuide(corners, target, { roads, zoom: 11 })!;
        const area = ringAreaSqMi(traceBorder(result).ring);
        expect(area).toBeLessThanOrEqual(target);
        expect(area).toBeGreaterThan(target * 0.995);
        expect(result[0].roads[0].road).toBe(roads[0]);
        expect(result[1].roads[0].road).toBe(roads[0]);
    }
});

async function denverRoads() {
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
    try {
        return await loadSnapRoads("roads");
    } finally {
        vi.unstubAllGlobals();
    }
}

test("fits a notched Littleton sketch to both guides without folding or losing all road matches", async () => {
    const roads = await denverRoads();
    const stroke: Point[] = [
        [-105.137, 39.656],
        [-104.924, 39.653],
        [-104.896, 39.642],
        [-104.84, 39.555],
        [-104.986, 39.542],
        [-105.028, 39.56],
        [-105.063, 39.592],
        [-105.103, 39.579],
        [-105.136, 39.621],
    ];
    const corners = sketchBorder(closeRing(stroke), 10.5, {
        roads,
        zoom: 10.5,
    });
    if (typeof corners === "string") throw new Error(corners);
    for (const target of [100, 1000]) {
        const result = fitToGuide(corners, target, { roads, zoom: 10.8 })!;
        const { ring, problem } = traceBorder(result);
        expect(problem).toBeNull();
        expect(ringProblem(ring)).toBeNull();
        expect(ringAreaSqMi(ring)).toBeGreaterThan(target * 0.995);
        expect(ringAreaSqMi(ring)).toBeLessThanOrEqual(target);
        expect(result.some((c) => c.roads.length)).toBe(true);
    }
});

test("keeps close streets when the full magnet pulls a radius over the guide", async () => {
    const roads = await denverRoads();
    const ring = closeRing(guideCircle([-105.02, 39.765], 100));
    const result = fitToGuide(
        borderFromRing(ring).corners,
        ringAreaSqMi(ring),
        { roads, zoom: 10.9 },
    )!;
    expect(result.some((c) => c.roads.length)).toBe(true);
    const area = ringAreaSqMi(traceBorder(result).ring);
    expect(area).toBeLessThanOrEqual(100);
    expect(area).toBeGreaterThan(99);
});
