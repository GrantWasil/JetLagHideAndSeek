import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, test, vi } from "vitest";

import { MEDIUM_BOUNDARY } from "@/live/board";
import {
    analyzeService,
    type LineService,
    type StopService,
} from "@/live/setup/service";
import {
    describeSamples,
    formatGap,
    formatHours,
    lineCaveat,
    lineGap,
    otherWay,
    reachTimes,
    stopGap,
    stopsByBand,
    stopsByReach,
} from "@/live/setup/service-text";
import { loadTimetable } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(
        new URL("../public-live", import.meta.url).pathname + path,
        "utf8",
    );

function point(
    stopId: string,
    count: number,
    typicalMinutes: number | null,
    { direction = 0, longestMinutes = 120 }: Partial<StopService> = {},
): StopService {
    return { stopId, direction, count, typicalMinutes, longestMinutes };
}

function line(
    typicalMinutes: number | null,
    longestMinutes: number,
    points: StopService[],
): LineService {
    return { routeId: "1", typicalMinutes, longestMinutes, points };
}

const DAY = { date: "2026-12-26", startMinute: 600, endMinute: 720 };

describe("the W on December 26 from 10 to noon", () => {
    let w: LineService;

    beforeAll(async () => {
        vi.stubGlobal("fetch", async (url: string) => {
            return new Response(readPublic(url));
        });
        const catalog = parseCatalog(
            JSON.parse(readPublic("/live/denver-transit.json")),
        );
        const timetable = await loadTimetable(
            catalog,
            serviceDay(catalog, DAY.date),
            { window: DAY },
        );
        const { lines } = analyzeService(timetable, {
            ...DAY,
            boundary: MEDIUM_BOUNDARY,
            hidingMinutes: 60,
            stopIds: [],
        });
        w = lines.find(
            ({ routeId }) => catalog.routeById.get(routeId)?.code === "W",
        )!;
    });

    const rowFor = (stopId: string) =>
        stopsByBand(w)
            .flatMap(({ label, items }) => items.map((row) => ({ label, row })))
            .find(({ row }) => row.slower.stopId === stopId)!;

    test("Red Rocks College runs half as often as Lakewood-Wadsworth", () => {
        const redRocks = rowFor("34240");
        const lakewood = rowFor("34237");
        expect(stopGap(redRocks.row.slower)).toBe("30 min");
        expect(redRocks.label).toBe("Up to 30 min");
        expect(stopGap(lakewood.row.slower)).toBe("15 min");
        expect(lakewood.label).toBe("Up to 15 min");
    });

    test("the branch leads the stop list and shows up beside the line's gap", () => {
        expect(stopsByBand(w)[0].label).toBe("Up to 30 min");
        expect(lineGap(w)).toBe("15 min");
        expect(lineCaveat(w)).toBe("Longest wait 30 min");
    });

    test("Federal Center keeps its two directions apart", () => {
        const { row } = rowFor("33741");
        expect(stopGap(row.slower)).toBe("30 min");
        expect(otherWay(row)).toBe("15 min the other way");
        expect(otherWay(rowFor("34237").row)).toBe("Both ways");
        expect(otherWay(rowFor("33727").row)).toBeUndefined();
    });
});

test("a gap just past a band's limit doesn't read as the limit", () => {
    expect(formatGap(15)).toBe("15 min");
    expect(formatGap(15.2)).toBe("16 min");
    expect(formatGap(60)).toBe("1 hr");
    expect(formatGap(119.5)).toBe("2 hr");
    expect(formatGap(75)).toBe("1 hr 15 min");
});

test("one trip and no trips never read as a gap", () => {
    expect(stopGap(point("a", 1, null))).toBe("1 trip");
    expect(stopGap(point("a", 0, null))).toBe("No trips");

    const rare = line(null, 120, [point("a", 2, 40), point("b", 1, null)]);
    expect(lineGap(rare)).toBe("Rare");
    expect(lineCaveat(rare)).toBe("At most 2 trips at a stop");

    const idle = line(null, 120, [point("a", 0, null)]);
    expect(lineGap(idle)).toBe("No trips");
    expect(lineCaveat(idle)).toBe("None in these hours");

    const patchy = line(15, 120, [point("a", 8, 15), point("b", 0, null)]);
    expect(lineGap(patchy)).toBe("15 min");
    expect(lineCaveat(patchy)).toBe("Some stops have no trips");
});

test("a line warns about its longest wait only when that differs", () => {
    const points = [point("a", 8, 15)];
    expect(lineCaveat(line(15, 15, points))).toBeUndefined();
    expect(lineCaveat(line(15, 30, points))).toBe("Longest wait 30 min");
});

test("hours read as Denver clock times", () => {
    expect(formatHours(DAY)).toBe("10 AM to 12 PM");
    expect(formatHours({ ...DAY, startMinute: 0, endMinute: 1440 })).toBe(
        "12 AM to midnight",
    );
    expect(formatHours({ ...DAY, startMinute: 570 })).toBe("9:30 AM to 12 PM");
});

describe("reach", () => {
    const stops = ["always", "early", "late", "never"].map((id) => ({
        id,
        name: id,
        lat: 39.7,
        lng: -105,
        mode: "bus" as const,
        routeIds: ["1"],
    }));
    const samples = [
        { departureMinutes: 600, reachedIds: ["always", "early"] },
        { departureMinutes: 605, reachedIds: ["always", "late"] },
        { departureMinutes: 610, reachedIds: ["always", "late"] },
    ];
    const summary = (...group: Parameters<typeof stopsByReach>) =>
        stopsByReach(...group).map(({ title, items }) => [
            title,
            ...items.map(({ id }) => id),
        ]);

    test("groups every hiding stop by how many departures reach it", () => {
        expect(summary(stops, samples, false)).toEqual([
            ["Every time", "always"],
            ["Sometimes", "late", "early"],
            ["Never", "never"],
        ]);
    });

    test("one departure either reaches a stop or misses it", () => {
        expect(summary(stops, samples.slice(0, 1), true)).toEqual([
            ["Reached", "always", "early"],
            ["Missed", "late", "never"],
        ]);
        expect(summary(stops.slice(0, 2), samples.slice(0, 1), true)).toEqual([
            ["Reached", "always", "early"],
        ]);
    });

    test("names the departures that change the answer", () => {
        expect(reachTimes(samples, "early")).toBe(
            "In reach only when leaving at 10:00 AM.",
        );
        expect(reachTimes(samples, "late")).toBe(
            "Out of reach when leaving at 10:00 AM.",
        );
        expect(reachTimes(samples, "always")).toBe(
            "In reach at every departure we tried.",
        );
        expect(reachTimes(samples, "never")).toBe(
            "Out of reach at every departure we tried.",
        );
    });

    test("says how the departures are spaced and that each gets the full timer", () => {
        expect(describeSamples(samples, DAY, 30)).toBe(
            "3 departures, 5 min apart. Each gets the full 30 min.",
        );
        const spread = [600, 611, 618].map((departureMinutes) => ({
            departureMinutes,
            reachedIds: [],
        }));
        expect(describeSamples(spread, DAY, 60)).toBe(
            "3 departures spread over 10 AM to 12 PM. Each gets the full 60 min.",
        );
    });
});
