import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
    type Catalog,
    dateProblem,
    parseCatalog,
    peekServiceDay,
    searchRoutes,
    serviceDay,
} from "@/live/transit";

const raw: unknown = JSON.parse(
    readFileSync(
        new URL("../public-live/live/denver-transit.json", import.meta.url),
        "utf8",
    ),
);
const catalog = parseCatalog(raw);
const stopIds = (date: string) =>
    serviceDay(catalog, date).stops.map((stop) => stop.id);
const routeIds = (date: string) =>
    serviceDay(catalog, date).routes.map((route) => route.id);

function tiny(): Record<string, unknown> {
    return {
        format: "rtd-live-catalog",
        schema: 1,
        feedVersion: "test-1",
        validFrom: "2026-12-01",
        validTo: "2026-12-31",
        timezone: "America/Denver",
        source: { url: "https://example.com/feed.zip", sha256: "a".repeat(64) },
        services: [
            ["WK", "1111100", "2026-12-01", "2026-12-31", [], ["2026-12-25"]],
        ],
        serviceSets: [[], [0]],
        routes: [
            ["L", "L", "Lakeside Line", "rail", "FF0000"],
            ["7", "7", "Seventh Avenue", "bus", ""],
        ],
        stops: [
            ["S1", "Lake Station", 39.7, -105, "rail", "", [0, 1, 1, 1, 0, 1]],
            ["B1", "7th & Elm", 39.71, -105, "bus", "E", [1, 0, 1]],
        ],
    };
}

describe("parseCatalog", () => {
    test("reads the real RTD release with explicit validity", () => {
        expect(catalog.feedVersion).toBe("Sep26-37484-25-26-20261211-135420");
        expect([catalog.validFrom, catalog.validTo]).toEqual([
            "2026-09-27",
            "2027-03-27",
        ]);
        expect(catalog.timezone).toBe("America/Denver");
        const rail = catalog.stops.filter(
            (stop) => stop.mode === "rail",
        ).length;
        expect([rail, catalog.stops.length - rail]).toEqual([67, 7381]);
        expect(catalog.routes).toHaveLength(131);
    });

    test("rejects malformed catalogs", () => {
        expect(() => parseCatalog({ ...tiny(), format: "other" })).toThrow();
        expect(() =>
            parseCatalog({ ...tiny(), validFrom: "2027-01-01" }),
        ).toThrow();
        const outOfRange = tiny();
        outOfRange.stops = [["S1", "Lake", 39.7, -105, "rail", "", [5, 1, 1]]];
        expect(() => parseCatalog(outOfRange)).toThrow(/out of range/);
        const duplicate = tiny();
        duplicate.stops = [
            ["S1", "Lake", 39.7, -105, "rail", "", [0, 1, 1]],
            ["S1", "Lake", 39.7, -105, "rail", "", [0, 1, 1]],
        ];
        expect(() => parseCatalog(duplicate)).toThrow(/duplicate stop/);
    });
});

describe("serviceDay", () => {
    test("rejects impossible and out-of-feed dates", () => {
        expect(dateProblem(catalog, "2026-02-30")).toBe("invalidDate");
        expect(dateProblem(catalog, "2026-12-21")).toBeNull();
        expect(dateProblem(catalog, "2026-09-26")).toBe("dateOutsideFeed");
        expect(dateProblem(catalog, "2027-03-28")).toBe("dateOutsideFeed");
        expect(() => serviceDay(catalog, "2027-03-28")).toThrow(RangeError);
    });

    test("resolves the weekday service once per date", () => {
        const day = serviceDay(catalog, "2026-12-21");
        expect(day.serviceIds).toEqual(["MT", "WK"]);
        expect(serviceDay(catalog, "2026-12-21")).toBe(day);
        const rail = day.stops.filter((stop) => stop.mode === "rail").length;
        expect([rail, day.stops.length - rail]).toEqual([67, 7301]);
    });

    test("peeks at a date without replacing the day in use", () => {
        const day = serviceDay(catalog, "2026-12-21");
        const christmas = peekServiceDay(catalog, "2026-12-25");
        expect([christmas.date, christmas.serviceIds]).toEqual([
            "2026-12-25",
            ["SU"],
        ]);
        expect(serviceDay(catalog, "2026-12-21")).toBe(day);
        expect(peekServiceDay(catalog, "2026-12-21")).toBe(day);
        expect(() => peekServiceDay(catalog, "2027-03-28")).toThrow(RangeError);
    });

    test("runs Sunday service on Christmas and New Year's Day", () => {
        expect(serviceDay(catalog, "2026-12-24").serviceIds).toEqual([
            "MT",
            "WK",
        ]);
        expect(serviceDay(catalog, "2026-12-25").serviceIds).toEqual(["SU"]);
        expect(serviceDay(catalog, "2027-01-01").serviceIds).toEqual(["SU"]);
        expect(stopIds("2026-12-25")).toEqual(stopIds("2026-12-27"));
        expect(stopIds("2027-01-01")).toEqual(stopIds("2026-12-27"));
        expect(stopIds("2026-12-25")).not.toEqual(stopIds("2026-12-24"));
    });

    test("switches to the winter service on January 3", () => {
        expect(serviceDay(catalog, "2027-01-02").serviceIds).toEqual(["SA"]);
        expect(serviceDay(catalog, "2027-01-03").serviceIds).toEqual([
            "SU_3883",
        ]);
        expect(serviceDay(catalog, "2027-01-04").serviceIds).toEqual([
            "MT_3883",
            "WK_3883",
        ]);
        expect(routeIds("2026-12-21")).toEqual(
            expect.arrayContaining(["101D", "101T"]),
        );
        expect(routeIds("2027-01-04")).not.toContain("101D");
        expect(routeIds("2027-01-04")).not.toContain("101T");
        expect(stopIds("2027-01-04")).not.toEqual(stopIds("2026-12-21"));
    });

    test("merges rail platforms into stations and keeps bus gates distinct", () => {
        const day = serviceDay(catalog, "2026-12-21");
        const union = day.stops.find((stop) => stop.id === "33727");
        expect(union).toMatchObject({ name: "Union Station", mode: "rail" });
        expect(union?.routeIds).toEqual(
            expect.arrayContaining(["101C", "113B", "A"]),
        );
        const gates = day.stops.filter((stop) =>
            stop.name.startsWith("Union Station Gate"),
        );
        expect(gates.length).toBeGreaterThan(5);
        expect(gates.every((stop) => stop.mode === "bus")).toBe(true);
        expect(day.stops.some((stop) => stop.id === "25430")).toBe(false);
    });

    test("keeps every serving route but only drop-off routes make a stop eligible", () => {
        const day = serviceDay(parseCatalog(tiny()), "2026-12-21");
        expect(day.stops.map((stop) => stop.id)).toEqual(["S1"]);
        expect(day.stops[0]).toMatchObject({
            routeIds: ["L", "7"],
            alightRouteIds: ["L"],
        });
        const real = serviceDay(catalog, "2026-12-21").stops;
        expect(
            real.some(
                (stop) => stop.routeIds.length > stop.alightRouteIds.length,
            ),
        ).toBe(true);
    });

    test("drops a holiday exception from a tiny feed", () => {
        const holiday: Catalog = parseCatalog(tiny());
        expect(serviceDay(holiday, "2026-12-25").stops).toEqual([]);
        expect(serviceDay(holiday, "2026-12-26").stops).toEqual([]);
        expect(serviceDay(holiday, "2026-12-24").stops).toHaveLength(1);
    });
});

describe("searchRoutes", () => {
    test("finds routes by human code and name", () => {
        expect(searchRoutes(catalog.routes, "W")[0].id).toBe("103W");
        expect(searchRoutes(catalog.routes, "0")[0].id).toBe("0");
        expect(searchRoutes(catalog.routes, "broadway")[0].id).toBe("0");
        expect(
            searchRoutes(catalog.routes, " Airport ").map((route) => route.id),
        ).toContain("A");
        expect(searchRoutes(catalog.routes, "freeride")[0].id).toBe("FREE");
        expect(searchRoutes(catalog.routes, "")).toHaveLength(
            catalog.routes.length,
        );
        expect(searchRoutes(catalog.routes, "zzz")).toEqual([]);
    });
});
