import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, test, vi } from "vitest";

import { MEDIUM_BOUNDARY, ringContains } from "@/live/board";
import {
    formatRate,
    heatColor,
    heatLevel,
    type HeatStop,
    heatStops,
    stopsByHeat,
} from "@/live/setup/heat";
import {
    analyzeService,
    type LineService,
    type StopService,
} from "@/live/setup/service";
import { loadTimetable } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const readPublic = (path: string) =>
    readFileSync(
        new URL("../public-live", import.meta.url).pathname + path,
        "utf8",
    );
const catalog = parseCatalog({
    format: "rtd-live-catalog",
    schema: 1,
    feedVersion: "test-1",
    validFrom: "2027-01-01",
    validTo: "2027-01-31",
    timezone: "America/Denver",
    source: { url: "https://example.com/feed.zip", sha256: "a".repeat(64) },
    services: [["ALL", "1111111", "2027-01-01", "2027-01-31", [], []]],
    serviceSets: [[0]],
    routes: [
        ["R10", "10", "Steady", "bus", ""],
        ["R20", "20", "Rush", "bus", ""],
        ["RW", "W", "Rail", "rail", ""],
    ],
    stops: [
        ["OAK", "Oak & 10th", 39.71, -105.01, "bus", "N", [0, 0, 0]],
        ["ELM", "Elm & 2nd", 39.72, -105.02, "bus", "", [1, 0, 0]],
        ["MAIN", "Main Station", 39.73, -105.03, "rail", "", [2, 0, 0]],
    ],
});
const FIVE_HOURS = {
    boundary: "all-stops" as const,
    date: "2027-01-04",
    startMinute: 600,
    endMinute: 900,
};

function pickups(
    stopId: string,
    count: number,
    change: Partial<StopService> = {},
): StopService {
    return {
        stopId,
        direction: 0,
        count,
        typicalMinutes: count > 1 ? 300 / count : null,
        longestMinutes: 60,
        ...change,
    };
}
const line = (routeId: string, ...points: StopService[]): LineService => ({
    routeId,
    typicalMinutes: null,
    longestMinutes: 60,
    points,
});
const heat = (...lines: LineService[]) => heatStops(lines, catalog, FIVE_HOURS);

describe("a stop's best line", () => {
    test("is the one with the most pickups over all the hours, not the shortest gap", () => {
        const [stop] = heat(
            line("R20", pickups("OAK", 6, { typicalMinutes: 5 })),
            line("R10", pickups("OAK", 10, { typicalMinutes: 30 })),
        );
        expect(stop).toMatchObject({
            id: "OAK",
            name: "Oak & 10th",
            lat: 39.71,
            lng: -105.01,
            route: { id: "R10", code: "10" },
            count: 10,
            perHour: 2,
        });
    });

    test("counts the stop once and never adds lines or directions together", () => {
        const stops = heat(
            line(
                "RW",
                pickups("MAIN", 15, { direction: 0 }),
                pickups("MAIN", 20, { direction: 1 }),
            ),
            line("R10", pickups("MAIN", 18), pickups("OAK", 5)),
        );
        expect(stops.map(({ id, count }) => [id, count])).toEqual([
            ["MAIN", 20],
            ["OAK", 5],
            ["ELM", 0],
        ]);
    });

    test("breaks a tie by the shorter longest wait, in any order", () => {
        const even = line("R10", pickups("OAK", 10, { longestMinutes: 30 }));
        const patchy = line("R20", pickups("OAK", 10, { longestMinutes: 200 }));
        for (const lines of [
            [even, patchy],
            [patchy, even],
        ])
            expect(heat(...lines)[0].route.id).toBe("R10");
    });

    test("keeps stops with no pickup in the hours, after the rest by name", () => {
        const stops = heat(
            line("R10", pickups("OAK", 0), pickups("ELM", 0)),
            line("RW", pickups("MAIN", 1)),
        );
        expect(stops.map(({ name, count }) => [name, count])).toEqual([
            ["Main Station", 1],
            ["Elm & 2nd", 0],
            ["Oak & 10th", 0],
        ]);
        expect(heat().every((stop) => stop.count === 0)).toBe(true);
    });

    test("needs a place for a stop that the catalog leaves out", () => {
        const loop = line("R10", pickups("LOOP", 50), pickups("OAK", 5));
        expect(heat(loop).map(({ id }) => id)).toEqual(["OAK", "ELM", "MAIN"]);
        const place = { id: "LOOP", name: "Loop", lat: 39.7, lng: -105 };
        const all = heatStops([loop], catalog, FIVE_HOURS, [
            {
                routeId: "R10",
                paths: [],
                stops: [{ ...place, pickupOnly: true }],
            },
        ]);
        expect(all.map(({ id }) => id)).toEqual(["LOOP", "OAK", "ELM", "MAIN"]);
        expect(all[0]).toMatchObject({ ...place, perHour: 10 });
    });
});

const stopWith = (count: number, hours = 5): HeatStop =>
    heatStops([line("R10", pickups("OAK", count))], catalog, {
        ...FIVE_HOURS,
        endMinute: 600 + hours * 60,
    })[0];
const group = (stop: HeatStop) => stopsByHeat([stop])[0].label;
const color = (stop: HeatStop) =>
    `#${heatColor(heatLevel(stop))
        .map((part) => Math.round(part).toString(16).padStart(2, "0"))
        .join("")}`;

describe("the color scale", () => {
    test.each([
        [0, "No pickups", "No pickups", "#727d8c"],
        [1, "1 pickup", "1 pickup", "#5c0015"],
        [2, "Under 2 an hour", "Under 1 an hour", "#db2615"],
        [5, "Under 2 an hour", "1 an hour", "#db2615"],
        [10, "2 to 4 an hour", "2 an hour", "#c18700"],
        [20, "4 to 6 an hour", "4 an hour", "#007f26"],
        [30, "6 or more an hour", "6 an hour", "#01503f"],
        [100, "6 or more an hour", "20 an hour", "#01503f"],
    ])("puts %i pickups in 5 hours at %s", (count, label, rate, hex) => {
        const stop = stopWith(count);
        expect(group(stop)).toBe(label);
        expect(formatRate(stop)).toBe(rate);
        expect(color(stop)).toBe(hex);
    });

    test("doesn't read one pickup in a short window as frequent", () => {
        const stop = stopWith(1, 0.1);
        expect(formatRate(stop)).toBe("1 pickup");
        expect(group(stop)).toBe("1 pickup");
    });

    test("never rounds a rate up into the next group", () => {
        const stop = stopWith(199, 50);
        expect(formatRate(stop)).toBe("3.9 an hour");
        expect(group(stop)).toBe("2 to 4 an hour");
    });

    test("lists the most frequent group first and leaves out empty ones", () => {
        const stops = heat(
            line("R10", pickups("OAK", 0), pickups("ELM", 30)),
            line("RW", pickups("MAIN", 21)),
        );
        expect(
            stopsByHeat(stops).map(({ label, items }) => [
                label,
                items.map(({ id }) => id),
            ]),
        ).toEqual([
            ["6 or more an hour", ["ELM"]],
            ["4 to 6 an hour", ["MAIN"]],
            ["No pickups", ["OAK"]],
        ]);
    });
});

describe("RTD on December 26 from 10 to noon", () => {
    const rtd = parseCatalog(
        JSON.parse(readPublic("/live/denver-transit.json")),
    );
    const day = {
        date: "2026-12-26",
        startMinute: 600,
        endMinute: 720,
        boundary: MEDIUM_BOUNDARY,
    };
    let stops: HeatStop[];

    beforeAll(async () => {
        vi.stubGlobal(
            "fetch",
            async (url: string) => new Response(readPublic(url)),
        );
        const timetable = await loadTimetable(rtd, serviceDay(rtd, day.date), {
            window: day,
        });
        const { lines } = analyzeService(timetable, {
            ...day,
            boundary: MEDIUM_BOUNDARY,
            hidingMinutes: 60,
            stopIds: [],
        });
        stops = heatStops(lines, rtd, day);
    });

    test("lists every stop where players can get off, even a stop without boarding", () => {
        const byId = new Map(stops.map((stop) => [stop.id, stop]));
        const inside = serviceDay(rtd, day.date).stops.filter((s) =>
            ringContains(day.boundary, [s.lng, s.lat]),
        );
        expect(
            inside.filter((stop) => !byId.has(stop.id)).map((s) => s.name),
        ).toEqual([]);
        expect(byId.get("10101")).toMatchObject({
            name: "Union Station Loop",
            count: 0,
            perHour: 0,
        });
    });

    test("matches the published W Line pickups", () => {
        const w = (name: string) =>
            stops.find((stop) => stop.name === name && stop.route.code === "W");
        expect(w("Lakewood-Wadsworth Station")).toMatchObject({
            count: 8,
            perHour: 4,
        });
        expect(w("Red Rocks College Station")).toMatchObject({
            count: 4,
            perHour: 2,
        });
    });

    test("has every kind of stop once, all on or inside the border", () => {
        expect(stops.length).toBeGreaterThan(5000);
        expect(new Set(stops.map(({ id }) => id)).size).toBe(stops.length);
        expect(
            stops.filter(
                ({ lat, lng }) => !ringContains(MEDIUM_BOUNDARY, [lng, lat]),
            ),
        ).toEqual([]);
        expect(stopsByHeat(stops).map(({ label }) => label)).toEqual([
            "6 or more an hour",
            "4 to 6 an hour",
            "2 to 4 an hour",
            "Under 2 an hour",
            "1 pickup",
            "No pickups",
        ]);
    });
});
