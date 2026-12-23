import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, test, vi } from "vitest";

import { MEDIUM_BOUNDARY } from "@/live/board";
import { stopsInside } from "@/live/setup/draft";
import {
    analyzeService,
    type LineService,
    type ServiceQuery,
    type StopService,
} from "@/live/setup/service";
import { tallyReach } from "@/live/setup/service-map";
import {
    describeDepartures,
    describeReach,
    formatGap,
    formatHours,
    lineCaveat,
    lineGap,
    otherWay,
    reachCount,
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

const HIDING_MINUTES = 60;
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);

/** Reads the published schedule for `DAY` and the Medium border. */
async function analyzeDay(query: Pick<ServiceQuery, "stopIds" | "origin">) {
    vi.stubGlobal("fetch", async (url: string) => {
        return new Response(readPublic(url));
    });
    const timetable = await loadTimetable(
        catalog,
        serviceDay(catalog, DAY.date),
        { window: { ...DAY, endMinute: DAY.endMinute + HIDING_MINUTES } },
    );
    return analyzeService(timetable, {
        ...DAY,
        boundary: MEDIUM_BOUNDARY,
        hidingMinutes: HIDING_MINUTES,
        ...query,
    });
}

describe("the W on December 26 from 10 to noon", () => {
    let w: LineService;

    beforeAll(async () => {
        const { lines } = await analyzeDay({ stopIds: [] });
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
    const tally = (total: number, hits: Record<string, number>) => ({
        total,
        hits: new Map(Object.entries(hits)),
    });
    const hours = tally(120, { always: 120, early: 1, late: 119, never: 0 });
    const summary = (...group: Parameters<typeof stopsByReach>) =>
        stopsByReach(...group).map(({ title, items }) => [
            title,
            ...items.map(({ id }) => id),
        ]);

    test("groups every hiding stop by how many departures reach it", () => {
        expect(summary(stops, hours)).toEqual([
            ["Every time", "always"],
            ["Sometimes", "late", "early"],
            ["Never", "never"],
        ]);
    });

    test("one departure either reaches a stop or misses it", () => {
        const once = tally(1, { always: 1, early: 1 });
        expect(summary(stops, once)).toEqual([
            ["Reached", "always", "early"],
            ["Missed", "late", "never"],
        ]);
        expect(summary(stops.slice(0, 2), once)).toEqual([
            ["Reached", "always", "early"],
        ]);
    });

    test("finds the minutes between samples from Union Station", async () => {
        const inside = stopsInside(
            serviceDay(catalog, DAY.date).stops,
            MEDIUM_BOUNDARY,
        );
        const { profile } = await analyzeDay({
            stopIds: inside.map(({ id }) => id),
            origin: inside.find(({ id }) => id === "33727"),
        });
        const sizes = (departure: number | null) =>
            stopsByReach(inside, tallyReach(profile!, departure)).map(
                ({ title, items }) => [title, items.length],
            );
        expect(sizes(null)).toEqual([
            ["Every time", 683],
            ["Sometimes", 3647],
            ["Never", 1256],
        ]);
        expect(sizes(612)).toEqual([
            ["Reached", 2174],
            ["Missed", 3412],
        ]);
    });

    test("counts a stop's departures out of all of them", () => {
        expect(describeReach(119, 120)).toBe("119 of 120 departures reach it.");
        expect(describeReach(1, 120)).toBe("1 of 120 departures reaches it.");
        expect(describeReach(120, 120)).toBe("All 120 departures reach it.");
        expect(describeReach(0, 120)).toBe(
            "None of the 120 departures reach it.",
        );
        expect(reachCount(119, 120)).toBe("119 of 120");
    });

    test("answers for the chosen minute before the hours", () => {
        const at = (reached: boolean) => ({ minute: 612, reached });
        expect(describeReach(119, 120, at(false))).toBe(
            "Out of reach leaving at 10:12 AM. 119 of 120 departures reach it.",
        );
        expect(describeReach(1, 120, at(true))).toBe(
            "In reach leaving at 10:12 AM. 1 of 120 departures reaches it.",
        );
    });

    test("hours of one minute have no count to give", () => {
        expect(describeReach(1, 1, { minute: 600, reached: true })).toBe(
            "In reach leaving at 10:00 AM.",
        );
        expect(reachCount(1, 1)).toBe("Reached");
        expect(reachCount(0, 1)).toBe("Missed");
    });

    test("names the first and last departure and gives each the full timer", () => {
        expect(describeDepartures(DAY, 30)).toBe(
            "120 departures, one each minute from 10:00 AM to 11:59 AM Denver time. Each gets the full 30 min.",
        );
        expect(
            describeDepartures({ ...DAY, startMinute: 0, endMinute: 1440 }, 60),
        ).toContain("1,440 departures, one each minute from 12:00 AM to 11:59");
        expect(describeDepartures({ ...DAY, endMinute: 601 }, 60)).toBe(
            "1 departure, at 10:00 AM Denver time. It gets the full 60 min.",
        );
    });
});
