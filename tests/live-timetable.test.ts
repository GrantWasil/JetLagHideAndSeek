import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import {
    loadTimetable,
    reachableStops,
    type Timetable,
} from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const PUBLIC = new URL("../public-live", import.meta.url);
const readPublic = (path: string) =>
    readFileSync(PUBLIC.pathname + path, "utf8");
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);
const SATURDAY = serviceDay(catalog, "2026-12-26");

const requests: string[] = [];
let respond: (url: string) => Response;

beforeEach(() => {
    requests.length = 0;
    respond = (url) => new Response(readPublic(url));
    vi.stubGlobal(
        "fetch",
        async (url: string, init?: { signal?: AbortSignal }) => {
            init?.signal?.throwIfAborted();
            requests.push(url);
            return respond(url);
        },
    );
});

const north = (meters: number) => 39.7 + meters / 111_195.08;
const LNG = -105;
const ORIGIN = { lat: north(0), lng: LNG };

const PLATFORMS: [string, number, number, string?][] = [
    ["HOME", north(0), LNG],
    ["WALK100", north(100), LNG],
    ["WALK449", north(-449), LNG],
    ["WALK451", north(451), LNG],
    ["B", north(10_000), LNG],
    ["B100", north(10_100), LNG],
    ["B299", north(9_701), LNG],
    ["B301", north(10_301), LNG],
    ["C", north(20_000), LNG],
    ["D", north(30_000), LNG],
    ["E", north(40_000), LNG],
    ["TRACK1", north(50_000), LNG, "STATION"],
    ["TRACK2", north(50_020), LNG, "STATION"],
];

const BOARD = 1;
const ALIGHT = 2;
const BOTH = 3;
type Call = [stop: string, flags: number, run: number, dwell: number];

function at(clock: string): number {
    const [hours, minutes, seconds = 0] = clock.split(":").map(Number);
    return hours * 3600 + minutes * 60 + seconds;
}

function pattern(calls: Call[], ...starts: string[]) {
    return [
        calls.flatMap(([stop, flags, run, dwell]) => [
            PLATFORMS.findIndex(([id]) => id === stop) * 4 + flags,
            run,
            dwell,
        ]),
        starts.map(at),
    ];
}

const ride = (from: string, to: string, start: string, run = 600) =>
    pattern(
        [
            [from, BOARD, 0, 0],
            [to, ALIGHT, run, 0],
        ],
        start,
    );

function file(url: string, change: Record<string, unknown> = {}) {
    const service = /service-(.*)\.json$/.exec(url)?.[1];
    return {
        format: "denver-timetable",
        schema: 1,
        feedVersion: catalog.feedVersion,
        sha256: catalog.source.sha256,
        ...(service
            ? { service, patterns: [ride("HOME", "B", "10:05")] }
            : { platforms: PLATFORMS }),
        ...change,
    };
}

function loadPatterns(...patterns: unknown[]): Promise<Timetable> {
    respond = (url) =>
        Response.json(file(url, url.includes("service-") ? { patterns } : {}));
    return loadTimetable(catalog, SATURDAY);
}

const reach = (
    timetable: Timetable,
    { leave = "10:00", hidingMinutes = 60, origin = ORIGIN } = {},
) =>
    Object.fromEntries(
        reachableStops(timetable, {
            origin,
            departureMinutes: at(leave) / 60,
            hidingMinutes,
        }),
    );

describe("reachableStops", () => {
    test("boards only at pickups and reports only drop-offs", async () => {
        const timetable = await loadPatterns(
            pattern(
                [
                    ["HOME", BOARD, 0, 0],
                    ["B", BOARD, 300, 0],
                    ["C", ALIGHT, 300, 0],
                    ["D", BOTH, 300, 0],
                ],
                "10:05",
            ),
            pattern(
                [
                    ["HOME", ALIGHT, 0, 0],
                    ["E", ALIGHT, 60, 0],
                ],
                "10:05",
            ),
        );
        expect(reach(timetable)).toEqual({ C: 900, D: 1200 });
    });

    test("needs the walk plus 45 seconds before the first departure", async () => {
        const timetable = await loadPatterns(
            ride("WALK100", "B", "10:02:23"),
            ride("WALK100", "C", "10:02:24"),
        );
        expect(reach(timetable)).toEqual({ C: 744 });
    });

    test("walks up to 450 meters to the first stop", async () => {
        const timetable = await loadPatterns(
            ride("WALK449", "B", "10:20"),
            ride("WALK451", "C", "10:20"),
        );
        expect(reach(timetable)).toEqual({ B: 1800 });
    });

    test("boards while a vehicle waits and counts its arrival, not its departure", async () => {
        const timetable = await loadPatterns(
            pattern(
                [
                    ["HOME", BOARD, 0, 45],
                    ["B", ALIGHT, 555, 120],
                    ["C", ALIGHT, 60, 0],
                ],
                "10:00",
            ),
        );
        expect(reach(timetable)).toEqual({ B: 600, C: 780 });
    });

    test("prefers an express that overtakes the vehicle ahead", async () => {
        const local: Call[] = [
            ["HOME", BOARD, 0, 0],
            ["B", ALIGHT, 600, 0],
            ["C", ALIGHT, 1200, 0],
        ];
        const timetable = await loadPatterns(
            pattern(local, "10:05", "10:25"),
            ride("HOME", "C", "10:10", 900),
        );
        expect(reach(timetable)).toEqual({ B: 900, C: 1500 });
    });

    test("changes vehicles after 90 seconds at the same platform", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B", "10:05"),
            ride("B", "C", "10:16:29"),
            ride("B", "D", "10:16:30"),
        );
        expect(reach(timetable)).toEqual({ B: 900, D: 1590 });
    });

    test("adds the walk between platforms, up to 300 meters", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B", "10:05"),
            ride("B100", "C", "10:18:08"),
            ride("B100", "D", "10:18:09"),
            ride("B299", "E", "10:30"),
            ride("B301", "TRACK1", "10:30"),
        );
        expect(reach(timetable)).toEqual({ B: 900, D: 1689, E: 2400 });
    });

    test("never joins two walks", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B299", "10:05"),
            ride("B", "C", "10:30"),
            ride("B100", "D", "10:30"),
        );
        expect(reach(timetable)).toEqual({ B299: 900, C: 2400 });
    });

    test("stops after three vehicles", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B", "10:01"),
            ride("B", "C", "10:13"),
            ride("C", "D", "10:25"),
            ride("D", "E", "10:37"),
        );
        expect(reach(timetable)).toEqual({ B: 660, C: 1380, D: 2100 });
    });

    test("counts an arrival at the deadline and nothing later", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B", "10:20"),
            ride("HOME", "C", "10:20:01"),
        );
        expect(reach(timetable, { hidingMinutes: 30 })).toEqual({ B: 1800 });
    });

    test("rides past midnight on the same service day", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "B", "23:50", 1200),
            ride("B", "C", "24:15"),
        );
        expect(reach(timetable, { leave: "23:45" })).toEqual({
            B: 1500,
            C: 2400,
        });
    });

    test("reports a station once, at its earliest platform", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "TRACK1", "10:10"),
            ride("HOME", "TRACK2", "10:05"),
        );
        expect(reach(timetable)).toEqual({ STATION: 900 });
    });

    test("finds nothing where no vehicle can be boarded", async () => {
        const timetable = await loadPatterns(ride("B", "C", "10:05"));
        expect(reach(timetable)).toEqual({});
    });
});

describe("loadTimetable", () => {
    test("requests the platforms and only that day's services", async () => {
        const weekday = await loadTimetable(
            catalog,
            serviceDay(catalog, "2026-12-21"),
        );
        expect(weekday.date).toBe("2026-12-21");
        expect(requests.sort()).toEqual([
            "/live/times/platforms.json",
            "/live/times/service-MT.json",
            "/live/times/service-WK.json",
        ]);
        requests.length = 0;
        await loadTimetable(catalog, serviceDay(catalog, "2026-12-25"));
        expect(requests.sort()).toEqual([
            "/live/times/platforms.json",
            "/live/times/service-SU.json",
        ]);
    });

    test("stops when the caller aborts", async () => {
        await expect(
            loadTimetable(catalog, SATURDAY, AbortSignal.abort()),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(requests).toEqual([]);
    });

    test.each([
        ["a newer feed", { sha256: "0".repeat(64) }],
        ["another feed version", { feedVersion: "other" }],
        ["another format", { format: "other" }],
        ["another schema", { schema: 2 }],
    ])("rejects files from %s", async (_, change) => {
        for (const name of ["platforms", "service-SA"]) {
            respond = (url) =>
                Response.json(file(url, url.includes(name) ? change : {}));
            await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow(
                name,
            );
        }
    });

    test.each([
        ["another service", { service: "SU" }],
        ["no patterns", { patterns: [] }],
        ["a partial call", { patterns: [[[1, 0], [0]]] }],
        ["a negative run", { patterns: [[[1, 0, 0, 18, -1, 0], [0]]] }],
        ["a fractional dwell", { patterns: [[[1, 0, 0.5, 18, 1, 0], [0]]] }],
        ["an unknown platform", { patterns: [[[400, 0, 0], [0]]] }],
        ["no starts", { patterns: [[[1, 0, 0], []]] }],
        [
            "unsorted starts",
            {
                patterns: [
                    [
                        [1, 0, 0],
                        [60, 0],
                    ],
                ],
            },
        ],
    ])("rejects a service with %s", async (_, change) => {
        respond = (url) =>
            Response.json(file(url, url.includes("service-") ? change : {}));
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow();
    });

    test("rejects a platform without coordinates", async () => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("platforms")
                        ? { platforms: [...PLATFORMS, ["X", null, LNG]] }
                        : {},
                ),
            );
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow();
    });

    test("rejects a missing file and a page served in its place", async () => {
        respond = (url) =>
            url.includes("service-")
                ? new Response("", { status: 404 })
                : Response.json(file(url));
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow("404");
        respond = () => new Response("<!doctype html>");
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow();
    });
});

describe("the published RTD timetable", () => {
    const UNION = { lat: 39.7527, lng: -105.0002 };
    const AIRPORT = "34503";

    test.each([
        ["2026-12-18", 2425],
        ["2026-12-21", 2425],
        ["2026-12-25", 1814],
        ["2026-12-26", 2144],
        ["2027-01-02", 2144],
        ["2027-01-03", 1838],
        ["2027-01-04", 2515],
        ["2027-01-08", 2515],
        ["2027-01-09", 2167],
    ])(
        "reaches eligible stops from Union Station on %s",
        async (date, count) => {
            const day = serviceDay(catalog, date);
            const reached = reachableStops(await loadTimetable(catalog, day), {
                origin: UNION,
                departureMinutes: 600,
                hidingMinutes: 60,
            });
            const eligible = new Set(day.stops.map((stop) => stop.id));
            expect(
                [...reached.keys()].filter((id) => !eligible.has(id)),
            ).toEqual([]);
            expect(Math.max(...reached.values())).toBeLessThanOrEqual(3600);
            expect(reached.size).toBe(count);
        },
    );

    test("reaches the airport on the 10:15 A Line but not in 51 minutes", async () => {
        const timetable = await loadTimetable(catalog, SATURDAY);
        const query = { origin: UNION, departureMinutes: 600 };
        expect(
            reachableStops(timetable, { ...query, hidingMinutes: 52 }).get(
                AIRPORT,
            ),
        ).toBe(52 * 60);
        expect(
            reachableStops(timetable, { ...query, hidingMinutes: 51 }).has(
                AIRPORT,
            ),
        ).toBe(false);
    });
});
