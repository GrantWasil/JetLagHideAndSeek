import { describe, expect, test } from "vitest";

import {
    type Point,
    ringAreaSqMi,
    ringContains,
    ringProblem,
    SIZE_GUIDANCE,
} from "@/live/board";
import { closeRing } from "@/live/setup/border";
import { guideCircle, radiusPoints } from "@/live/setup/radius";

const UNION_STATION: Point = [-104.9999, 39.7527];
const MILES_PER_DEGREE = 69.0934;

function milesFrom(center: Point, [lng, lat]: Point): number {
    const middle = ((center[1] + lat) / 2) * (Math.PI / 180);
    return Math.hypot(
        (lng - center[0]) * MILES_PER_DEGREE * Math.cos(middle),
        (lat - center[1]) * MILES_PER_DEGREE,
    );
}

describe("a radius border", () => {
    test.each([0.5, 5, 17.8])("keeps every corner %s miles out", (miles) => {
        const points = radiusPoints(UNION_STATION, miles);
        expect(points).toHaveLength(16);
        for (const point of points)
            expect(milesFrom(UNION_STATION, point) / miles).toBeCloseTo(1, 3);
    });

    test("spaces its corners evenly and can be saved as a border", () => {
        const points = radiusPoints(UNION_STATION, 5);
        const ring = closeRing(points);
        const sides = points.map((point, i) => milesFrom(point, ring[i + 1]));
        expect(Math.max(...sides) / Math.min(...sides)).toBeCloseTo(1, 2);
        expect(ringProblem(ring)).toBeNull();
        expect(ringContains(ring, UNION_STATION)).toBe(true);
    });

    test.each([
        SIZE_GUIDANCE.small.areaSqMi[1],
        SIZE_GUIDANCE.medium.areaSqMi[1],
    ])("fills a %s sq mi guide without going over", (guide) => {
        const area = ringAreaSqMi(closeRing(guideCircle(UNION_STATION, guide)));
        expect(area).toBeLessThanOrEqual(guide);
        expect(area).toBeGreaterThan(guide * 0.99);
    });
});
