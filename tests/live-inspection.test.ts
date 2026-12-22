import { describe, expect, test } from "vitest";

import { inspectStop } from "@/live/inspection";
import type { TransitStop } from "@/live/transit";

const stop = (id: string, ...routeIds: string[]): TransitStop => ({
    id,
    name: id,
    lat: 39.7,
    lng: -105,
    mode: "rail",
    routeIds,
});
const lakewood = stop("Lakewood", "W");
const union = stop("Union", "C", "E", "W");
const airport = stop("Airport", "A");

describe("inspectStop", () => {
    test("a stop on one line opens that line", () => {
        expect(inspectStop(undefined, lakewood).routeId).toBe("W");
        expect(
            inspectStop({ stop: lakewood, routeId: "W" }, airport).routeId,
        ).toBe("A");
    });

    test("a hub waits for a choice, then keeps a line it is on", () => {
        expect(inspectStop(undefined, union).routeId).toBeUndefined();
        expect(
            inspectStop({ stop: lakewood, routeId: "W" }, union).routeId,
        ).toBe("W");
        expect(
            inspectStop({ stop: airport, routeId: "A" }, union).routeId,
        ).toBeUndefined();
    });
});
