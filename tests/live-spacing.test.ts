import { describe, expect, test } from "vitest";

import { spacedStops, type SpacingInput } from "@/live/setup/spacing";
import type { DayStop } from "@/live/transit";

const MILES_PER_DEGREE = 69;

function stop(
    id: string,
    miles: number,
    mode: "rail" | "bus" = "bus",
    lines = 1,
): DayStop {
    const alightRouteIds = Array.from({ length: lines }, (_, i) => `L${i}`);
    return {
        id,
        name: id,
        lat: 39.7 + miles / MILES_PER_DEGREE,
        lng: -105,
        mode,
        routeIds: alightRouteIds,
        alightRouteIds,
    };
}
const pick = (candidates: DayStop[], input: Partial<SpacingInput> = {}) =>
    spacedStops({
        candidates,
        retained: [],
        slots: candidates.length,
        radiusMiles: 0.25,
        ...input,
    });

describe("spacing out stops", () => {
    test("ranks rail by drop-off lines and literal ID, deferring overlapping zones", () => {
        const rail = [
            {
                ...stop("9", 0, "rail"),
                routeIds: ["L0", "pickup-only", "another-pickup"],
            },
            stop("10", 1, "rail"),
            stop("busy", 2, "rail", 3),
            stop("close", 2.4, "rail", 2),
            stop("apart", 2.6, "rail", 2),
        ];
        expect(pick(rail, { slots: 4 })).toEqual(["busy", "apart", "10", "9"]);
        expect(pick(rail)).toEqual(["busy", "apart", "10", "9", "close"]);
        expect(pick(rail, { slots: 2 })).toEqual(["busy", "apart"]);
        expect(pick(rail, { slots: 3, radiusMiles: 0.05 })).toEqual([
            "busy",
            "apart",
            "close",
        ]);
    });

    test("prefers rail, then lines, then distance near the widest gap", () => {
        const held = [stop("held", 0)];
        const first = (...stops: DayStop[]) =>
            pick(stops, { retained: held, slots: 1, radiusMiles: 6 })[0];
        const far = stop("far", 10);
        expect(first(far, stop("rail", 9.1, "rail"))).toBe("rail");
        expect(first(far, stop("rail", 8.9, "rail"))).toBe("far");
        expect(first(far, stop("lines", 9.1, "bus", 2))).toBe("lines");
        expect(first(far, stop("lines", 8.9, "bus", 2))).toBe("far");
        expect(
            first(stop("rail", 9.1, "rail"), stop("lines", 10, "bus", 9)),
        ).toBe("rail");
        expect(first(stop("a", 9.5), far)).toBe("far");
        expect(first(stop("9", 10), stop("10", 10))).toBe("10");
    });

    test("measures from stops already held without listing them again", () => {
        const held = [stop("held", 0), stop("held too", 10)];
        const buses = [stop("near", 1), stop("middle", 5), stop("end", 9)];
        expect(pick(buses, { retained: held })).toEqual([
            "middle",
            "end",
            "near",
        ]);
        const station = stop("station", 0.3, "rail");
        expect(pick([station, ...buses], { retained: held, slots: 1 })).toEqual(
            ["middle"],
        );
    });

    test("starts a bus-only board at the stop with the most lines", () => {
        const buses = [
            stop("b", 0),
            stop("hub", 2, "bus", 4),
            stop("c", 3),
            stop("a", 9),
        ];
        expect(pick(buses, { slots: 2 })).toEqual(["hub", "a"]);
        expect(pick([stop("b", 0), stop("a", 5)], { slots: 1 })).toEqual(["a"]);
    });

    test("lists stops that share a place once each, and never more than exist", () => {
        const pair = [stop("b", 0), stop("a", 0), stop("c", 0)];
        expect(pick(pair, { slots: 10 })).toEqual(["a", "b", "c"]);
        expect(pick([...pair, pair[0]], { retained: [pair[2]] })).toEqual([
            "a",
            "b",
        ]);
        expect(pick([stop("only", 0)], { slots: 10 })).toEqual(["only"]);
        expect(pick([], { slots: 10 })).toEqual([]);
        expect(pick(pair, { slots: 0 })).toEqual([]);
    });
});
