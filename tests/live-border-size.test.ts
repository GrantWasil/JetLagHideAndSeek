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
import { loadSnapRoads, type Road } from "@/live/setup/roads";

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

test("keeps close streets when the full magnet pulls a radius over the guide", async () => {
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
        const roads = await loadSnapRoads("roads");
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
    } finally {
        vi.unstubAllGlobals();
    }
});
