import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import type { TransitLine } from "@/live/lines";
import { parseCatalog, serviceDay } from "@/live/transit";

const CATALOG_URL = "/live/denver-transit.json";
const LINES_URL = "/live/denver-lines.json";
const readPublic = (path: string) =>
    readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
const SHA = "a".repeat(64);

const rawCatalog = {
    format: "rtd-live-catalog",
    schema: 1,
    feedVersion: "test-1",
    validFrom: "2026-12-01",
    validTo: "2027-01-31",
    timezone: "America/Denver",
    source: { url: "https://example.com/feed.zip", sha256: SHA },
    services: [
        ["WK", "1111100", "2026-12-01", "2027-01-02", [], ["2026-12-25"]],
        ["SU", "0000001", "2026-12-01", "2027-01-02", ["2026-12-25"], []],
        ["WK2", "1111100", "2027-01-03", "2027-01-31", [], []],
    ],
    serviceSets: [[], [0], [0, 1, 2], [1], [2]],
    routes: [
        ["7", "7", "Seventh Avenue", "bus", ""],
        ["103W", "W", "W Line", "rail", "FF0000"],
        ["9", "9", "Ninth Avenue", "bus", ""],
    ],
    stops: [
        ["B1", "7th & Elm", 39.71, -105.01, "bus", "W", [0, 2, 2]],
        ["B2", "7th & Oak", 39.72, -105.02, "bus", "", [0, 3, 2, 2, 2, 2]],
        ["B3", "7th & Pine", 39.73, -105.03, "bus", "", [0, 4, 4]],
        ["ST", "Lake Station", 39.7, -105, "rail", "", [0, 0, 1, 1, 2, 2]],
    ],
};
const catalog = parseCatalog(rawCatalog);

const MAIN = [3971000, -10501000, 1000, -1000];
const BACK = [3972000, -10502000, -1000, 1000];
const BRANCH = [3971000, -10501000, 2000, -2000];
const seventh = (...paths: unknown[]) => [
    "7",
    paths,
    [
        ["G1", "Lake Station Gate A", 39.7003, -105.0003, ["WK"]],
        ["G2", "Lake Station Gate B", 39.7004, -105.0004, ["SU", "WK2"]],
    ],
];
const LINE = seventh(
    [["SU", "WK"], MAIN],
    [["WK", "WK2"], BACK],
    [["WK2"], BRANCH],
);
const linesFile = (change: Record<string, unknown> = {}) => ({
    format: "denver-lines",
    schema: 1,
    feedVersion: "test-1",
    sha256: SHA,
    lines: [LINE, ["103W", [[["SU"], MAIN]], []], ["9", [[["SU"], MAIN]], []]],
    ...change,
});

const requests: string[] = [];
let respond: (
    url: string,
    signal?: AbortSignal | null,
) => Response | Promise<Response>;
let loadLine: typeof import("@/live/lines").loadLine;
let findLine: typeof import("@/live/lines").findLine;

const serve =
    (lines: unknown = linesFile(), schedule: unknown = rawCatalog) =>
    (url: string) =>
        Response.json(url === LINES_URL ? lines : schedule);

beforeEach(async () => {
    requests.length = 0;
    respond = serve();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        requests.push(url);
        return respond(url, init?.signal);
    });
    vi.resetModules();
    ({ findLine, loadLine } = await import("@/live/lines"));
});

const query = { feedVersion: "test-1", date: "2026-12-21", routeId: "7" };
const stopIds = (line: TransitLine) => line.stops.map((stop) => stop.id);

describe("loadLine", () => {
    test("returns each path and stop of the line on that date", async () => {
        expect(await loadLine({ ...query, catalog })).toEqual({
            routeId: "7",
            paths: [
                [
                    [39.71, -105.01],
                    [39.72, -105.02],
                ],
                [
                    [39.72, -105.02],
                    [39.71, -105.01],
                ],
            ],
            stops: [
                {
                    id: "B1",
                    name: "7th & Elm",
                    lat: 39.71,
                    lng: -105.01,
                    pickupOnly: false,
                },
                {
                    id: "B2",
                    name: "7th & Oak",
                    lat: 39.72,
                    lng: -105.02,
                    pickupOnly: true,
                },
                {
                    id: "ST",
                    name: "Lake Station",
                    lat: 39.7,
                    lng: -105,
                    pickupOnly: true,
                },
                {
                    id: "G1",
                    name: "Lake Station Gate A",
                    lat: 39.7003,
                    lng: -105.0003,
                    pickupOnly: true,
                },
            ],
        });
    });

    test("follows holidays and the January schedule change", async () => {
        const on = async (date: string) => {
            const line = await loadLine({ ...query, date, catalog });
            return [line.paths.map((path) => path[1]), stopIds(line)];
        };
        expect(await on("2026-12-25")).toEqual([
            [[39.72, -105.02]],
            ["B1", "B2", "G2"],
        ]);
        expect(await on("2027-01-04")).toEqual([
            [
                [39.71, -105.01],
                [39.73, -105.03],
            ],
            ["B1", "B2", "B3", "G2"],
        ]);
    });

    test("leaves the catalog's cached day and stops alone", async () => {
        const day = serviceDay(catalog, "2026-12-24");
        await loadLine({ ...query, catalog });
        expect(catalog.currentDay).toBe(day);
        expect(catalog.stopIds.has("G1")).toBe(false);
    });

    test.each([
        ["an impossible date", { date: "2026-02-30" }],
        ["a date outside the schedule", { date: "2027-02-01" }],
        ["a line that isn't running", { routeId: "9" }],
        ["an unknown line", { routeId: "W" }],
        ["another schedule", { feedVersion: "test-0" }],
    ])("rejects %s, then loads a valid line", async (_, change) => {
        await expect(
            loadLine({ ...query, ...change, catalog }),
        ).rejects.toThrow();
        expect((await loadLine({ ...query, catalog })).paths).toHaveLength(2);
    });

    test.each([
        ["another format", { format: "other" }],
        ["a newer schema", { schema: 2 }],
        ["another schedule", { feedVersion: "test-0" }],
        ["another ZIP", { sha256: "b".repeat(64) }],
        ["no lines", { lines: undefined }],
        ["a line without paths", { lines: [seventh()] }],
        ["a single point", { lines: [seventh([["WK"], [3971000, 0]])] }],
        ["half a point", { lines: [seventh([["WK"], [...MAIN, 1000]])] }],
        [
            "a fractional step",
            { lines: [seventh([["WK"], [3971000, -10501000, 0.5, 1]])] },
        ],
        [
            "a path that leaves the globe",
            { lines: [seventh([["WK"], [...MAIN, 9e6, 0]])] },
        ],
        [
            "an unknown service",
            { lines: [seventh([["WK"], MAIN], [["XX"], BRANCH])] },
        ],
        [
            "a stop off the globe",
            {
                lines: [
                    ["7", [[["WK"], MAIN]], [["G1", "Gate", 397, 0, ["WK"]]]],
                ],
            },
        ],
    ])("rejects a line file with %s", async (_, change) => {
        respond = serve(linesFile(change));
        await expect(loadLine({ ...query, catalog })).rejects.toThrow();
    });
});

describe("findLine", () => {
    test("finds nothing for a line without a path on the date", async () => {
        const find = (change: Record<string, string>) =>
            findLine({ ...query, ...change, catalog });
        expect(await find({ routeId: "9" })).toBeNull();
        expect(await find({ routeId: "W" })).toBeNull();
        const sunday = await find({ routeId: "9", date: "2026-12-25" });
        expect(sunday?.paths).toHaveLength(1);
    });

    test.each([
        ["the file is down", () => new Response("", { status: 503 })],
        ["the file is broken", () => new Response("<!doctype html>")],
        [
            "the file is from another schedule",
            () => Response.json(linesFile({ feedVersion: "test-0" })),
        ],
        [
            "the line has an unknown service",
            () =>
                Response.json(linesFile({ lines: [seventh([["XX"], MAIN])] })),
        ],
    ])("rejects when %s, then finds the line on a retry", async (_, broken) => {
        respond = broken;
        await expect(findLine({ ...query, catalog })).rejects.toThrow();
        respond = serve();
        const line = await findLine({ ...query, catalog });
        expect(line?.paths).toHaveLength(2);
    });
});

describe("loading the files", () => {
    test("shares one request that never names the line", async () => {
        const [seventhLine, wLine] = await Promise.all([
            loadLine({ ...query, date: "2026-12-25", catalog }),
            loadLine({
                ...query,
                date: "2026-12-25",
                routeId: "103W",
                catalog,
            }),
        ]);
        await loadLine({ ...query, catalog });
        expect([seventhLine.routeId, wLine.routeId]).toEqual(["7", "103W"]);
        expect(requests).toEqual([LINES_URL]);
    });

    test("fetches the public catalog once when the caller has none", async () => {
        await Promise.all([loadLine(query), loadLine(query)]);
        const line = await loadLine(query);
        expect(stopIds(line)).toEqual(["B1", "B2", "ST", "G1"]);
        expect(requests.sort()).toEqual([LINES_URL, CATALOG_URL]);
    });

    test("retries only the file that failed", async () => {
        respond = (url) =>
            url === LINES_URL
                ? new Response("", { status: 503 })
                : serve()(url);
        await expect(loadLine(query)).rejects.toThrow("503");
        await vi.waitFor(() => expect(requests).toHaveLength(2));
        respond = serve();
        expect((await loadLine(query)).paths).toHaveLength(2);
        expect(requests.sort()).toEqual([LINES_URL, LINES_URL, CATALOG_URL]);
    });

    test.each([
        [
            "a dropped connection",
            () => Promise.reject(new TypeError("offline")),
        ],
        ["a page in its place", () => new Response("<!doctype html>")],
        ["half a file", () => new Response('{"format":"denver-lines"')],
        ["an older file", () => Response.json(linesFile({ sha256: "old" }))],
    ])("recovers from %s", async (_, broken) => {
        respond = (url) => (url === LINES_URL ? broken() : serve()(url));
        const failed = [loadLine(query), loadLine(query)];
        for (const attempt of failed) await expect(attempt).rejects.toThrow();
        respond = serve();
        expect((await loadLine(query)).paths).toHaveLength(2);
    });

    test("gives up on a stalled file, then loads it", async () => {
        vi.useFakeTimers();
        const timeout = vi
            .spyOn(AbortSignal, "timeout")
            .mockImplementation((ms) => {
                const controller = new AbortController();
                setTimeout(() => controller.abort(new Error("stalled")), ms);
                return controller.signal;
            });
        respond = (_, signal) =>
            new Promise((_, reject) => {
                signal?.addEventListener("abort", () => reject(signal.reason));
            });
        const failed = expect(loadLine({ ...query, catalog })).rejects.toThrow(
            "stalled",
        );
        await vi.advanceTimersByTimeAsync(20_000);
        await failed;
        vi.useRealTimers();
        timeout.mockRestore();
        respond = serve();
        expect((await loadLine({ ...query, catalog })).paths).toHaveLength(2);
    });

    test("refetches a catalog that doesn't match the game's schedule", async () => {
        respond = serve(linesFile(), { ...rawCatalog, feedVersion: "test-0" });
        await expect(loadLine(query)).rejects.toThrow("test-1");
        respond = serve();
        expect((await loadLine(query)).paths).toHaveLength(2);
    });
});

describe("the published RTD lines", () => {
    const rtd = parseCatalog(JSON.parse(readPublic(CATALOG_URL)));
    const load = (routeId: string, date: string) =>
        loadLine({ feedVersion: rtd.feedVersion, date, routeId, catalog: rtd });
    const EAST_METERS = 85_500;
    const NORTH_METERS = 111_195;

    beforeEach(() => {
        respond = (url) => new Response(readPublic(url));
    });

    function metersToPath(
        stop: { lat: number; lng: number },
        path: [number, number][],
    ) {
        const flat = path.map(([lat, lng]) => [
            (lat - stop.lat) * NORTH_METERS,
            (lng - stop.lng) * EAST_METERS,
        ]);
        return Math.min(
            ...flat.slice(1).map(([y, x], i) => {
                const [fromY, fromX] = flat[i];
                const [dy, dx] = [y - fromY, x - fromX];
                const square = dy * dy + dx * dx;
                const along = square ? -(fromY * dy + fromX * dx) / square : 0;
                const t = Math.min(1, Math.max(0, along));
                return Math.hypot(fromY + t * dy, fromX + t * dx);
            }),
        );
    }

    test.each(["2026-12-26", "2027-01-04"])(
        "draws the W Line from Golden to Union Station on %s",
        async (date) => {
            const line = await load("103W", date);
            const west = [...line.stops].sort((a, b) => a.lng - b.lng);
            expect(west.map((stop) => stop.name)).toEqual([
                "Jefferson CO Government-Golden Station",
                "Red Rocks College Station",
                "Federal Center Station",
                "Oak Station",
                "Garrison Station",
                "Lakewood-Wadsworth Station",
                "Lamar Station",
                "Sheridan Station",
                "Perry Station",
                "Knox Station",
                "Decatur-Federal Station",
                "Empower Field at Mile High",
                "Auraria West Campus Station",
                "Ball Arena / Elitch Gardens Station",
                "Union Station",
            ]);
            expect(line.paths).toHaveLength(5);
            const complete = line.paths.filter((path) =>
                west.every((stop) => metersToPath(stop, path) < 150),
            );
            expect(complete.length).toBeGreaterThanOrEqual(2);
        },
    );

    test.each([
        ["0", "2026-12-26", 2, 71],
        ["15", "2026-12-25", 18, 128],
        ["15", "2026-12-28", 13, 128],
        ["FREE", "2026-12-28", 6, 38],
        ["101E", "2026-12-28", 5, 22],
        ["131", "2027-01-04", 2, 65],
        ["FF2", "2027-01-04", 6, 21],
    ])(
        "keeps every branch and stop of %s on %s",
        async (routeId, date, paths, stops) => {
            const line = await load(routeId, date);
            expect([line.paths.length, line.stops.length]).toEqual([
                paths,
                stops,
            ]);
        },
    );

    test("includes a pickup-only gate that can't be a hiding stop", async () => {
        const gate = "34326";
        expect(rtd.stopIds.has(gate)).toBe(false);
        const line = await load("0", "2026-12-26");
        expect(line.stops.find((stop) => stop.id === gate)?.pickupOnly).toBe(
            true,
        );
    });

    test.each([
        "2026-12-25",
        "2026-12-26",
        "2026-12-28",
        "2027-01-03",
        "2027-01-04",
        "2027-01-09",
    ])("covers exactly the lines that run on %s", async (date) => {
        const running = new Set(
            serviceDay(rtd, date).routes.map((route) => route.id),
        );
        const drawn = new Set<string>();
        for (const { id } of rtd.routes) {
            const line = await load(id, date).catch(() => null);
            if (!line) continue;
            drawn.add(id);
            expect(new Set(stopIds(line)).size).toBe(line.stops.length);
        }
        expect(drawn).toEqual(running);
    });
});
