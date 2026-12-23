import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import { suggestionWindow } from "@/live/setup/suggest";
import {
    loadTimetable,
    reachableStops,
    type Timetable,
} from "@/live/setup/timetable";
import { parseCatalog, type ServiceDay, serviceDay } from "@/live/transit";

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

const PLATFORMS: [string, number, number, string?, string?][] = [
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
    ["FAR_TRACK", north(50_313), LNG, "STATION"],
    ["BUS_GATE", north(49_650), LNG, "BUS_GATE", "STATION"],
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

const [template] = SATURDAY.stops;
const withFakeStops = (day: ServiceDay): ServiceDay => ({
    ...day,
    stops: PLATFORMS.map(([id, , , station = id]) => ({
        ...template,
        id: station,
    })),
});

function loadPatterns(...patterns: unknown[]): Promise<Timetable> {
    respond = (url) =>
        Response.json(file(url, url.includes("service-") ? { patterns } : {}));
    return loadTimetable(catalog, withFakeStops(SATURDAY));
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

    test("allows long walks within a station and charges the full transfer time", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "TRACK1", "10:05"),
            ride("FAR_TRACK", "C", "10:21:37"),
            ride("FAR_TRACK", "D", "10:21:38"),
            ride("BUS_GATE", "E", "10:25"),
        );
        expect(reach(timetable)).toEqual({ STATION: 900, D: 1898, E: 2100 });
    });

    test("counts a bus gate separately when it shares a station with rail", async () => {
        const timetable = await loadPatterns(
            ride("HOME", "BUS_GATE", "10:05"),
            ride("TRACK1", "C", "10:30"),
        );
        expect(reach(timetable)).toEqual({ BUS_GATE: 900, C: 2400 });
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

describe("a departure window near midnight", () => {
    const FRIDAY = serviceDay(catalog, "2026-12-18");
    const early = suggestionWindow(30, 60);
    const late = suggestionWindow(23 * 60 + 30, 180);
    const servicesFor = async (
        date: string,
        window: ReturnType<typeof suggestionWindow>,
    ) => {
        requests.length = 0;
        const day = serviceDay(catalog, date);
        await loadTimetable(catalog, day, { window });
        return requests
            .flatMap((url) => /service-(.*)\.json$/.exec(url)?.[1] ?? [])
            .sort();
    };

    test("rides the previous date's last trips after midnight", async () => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("service-WK")
                        ? {
                              patterns: [
                                  ride("HOME", "B", "24:40"),
                                  ride("HOME", "C", "23:50", 3600),
                                  ride("HOME", "D", "0:40"),
                              ],
                          }
                        : url.includes("service-")
                          ? { patterns: [ride("B", "E", "0:55")] }
                          : {},
                ),
            );
        const timetable = await loadTimetable(
            catalog,
            withFakeStops(serviceDay(catalog, "2026-12-19")),
            { window: early },
        );
        expect(reach(timetable, { leave: "0:30" })).toEqual({
            B: 1200,
            E: 2100,
        });
    });

    test("changes to the next date's trips after midnight", async () => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("service-SA")
                        ? { patterns: [ride("B", "C", "0:10")] }
                        : url.includes("service-")
                          ? { patterns: [ride("HOME", "B", "23:40")] }
                          : {},
                ),
            );
        const timetable = await loadTimetable(catalog, withFakeStops(FRIDAY), {
            window: late,
        });
        expect(reach(timetable, { leave: "23:30" })).toEqual({
            B: 1200,
            C: 3000,
        });
    });

    test("rides through a stop that the chosen date doesn't serve without listing it", async () => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("service-")
                        ? {
                              patterns: [
                                  ride("HOME", "B", "24:40"),
                                  ride("B", "C", "24:55"),
                              ],
                          }
                        : {},
                ),
            );
        const day = withFakeStops(serviceDay(catalog, "2026-12-19"));
        const timetable = await loadTimetable(
            catalog,
            { ...day, stops: day.stops.filter(({ id }) => id !== "B") },
            { window: early },
        );
        expect(reach(timetable, { leave: "0:30" })).toEqual({ C: 2100 });
    });

    test("fetches a service that runs on both dates once and applies it to each", async () => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("service-")
                        ? {
                              patterns: [
                                  ride("HOME", "B", "0:40"),
                                  ride("HOME", "C", "24:45"),
                              ],
                          }
                        : {},
                ),
            );
        const tuesday = withFakeStops(serviceDay(catalog, "2026-12-22"));
        const timetable = await loadTimetable(catalog, tuesday, {
            window: early,
        });
        expect(requests.sort()).toEqual([
            "/live/times/platforms.json",
            "/live/times/service-MT.json",
            "/live/times/service-WK.json",
        ]);
        expect(reach(timetable, { leave: "0:30" })).toEqual({
            B: 1200,
            C: 1500,
        });
    });

    test("adds a neighboring date only when the window touches it", async () => {
        const hidingMinutes = 60;
        const on = (departureMinutes: number) =>
            servicesFor(
                "2026-12-26",
                suggestionWindow(departureMinutes, hidingMinutes),
            );
        expect(await on(4 * 60 - 1)).toEqual(["SA", "SU"]);
        expect(await on(4 * 60)).toEqual(["SA"]);
        expect(await on(22 * 60 + 45)).toEqual(["SA"]);
        expect(await on(22 * 60 + 46)).toEqual(["SA", "SU"]);
    });

    test("follows holidays, schedule changes and the feed's first and last dates", async () => {
        expect(await servicesFor("2026-12-24", late)).toEqual([
            "MT",
            "SU",
            "WK",
        ]);
        expect(await servicesFor("2027-01-02", late)).toEqual([
            "SA",
            "SU_3883",
        ]);
        expect(await servicesFor("2027-01-03", early)).toEqual([
            "SA",
            "SU_3883",
        ]);
        expect(await servicesFor(catalog.validFrom, early)).toEqual(["SU"]);
        expect(await servicesFor(catalog.validTo, late)).toEqual(["SA_3883"]);
    });

    test("leaves the catalog's cached day alone", async () => {
        const day = serviceDay(catalog, "2026-12-26");
        await loadTimetable(catalog, day, { window: early });
        expect(catalog.currentDay).toBe(day);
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
            loadTimetable(catalog, SATURDAY, { signal: AbortSignal.abort() }),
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

    test("keeps lines and directions apart when their trips match", async () => {
        const trip = ride("HOME", "B", "10:05");
        const timetable = await loadPatterns(
            [...trip, "103W", 0],
            [...trip, "103W", 1],
            [...trip, "15", 0],
            [...trip, "15", null],
        );
        expect(
            timetable.patterns.map(({ routeId, direction, starts }) => [
                routeId,
                direction,
                [...starts],
            ]),
        ).toEqual([
            ["103W", 0, [at("10:05")]],
            ["103W", 1, [at("10:05")]],
            ["15", 0, [at("10:05")]],
            ["15", null, [at("10:05")]],
        ]);
        expect(reach(timetable)).toEqual({ B: 900 });
    });

    test("routes rows that predate lines and directions", async () => {
        const timetable = await loadPatterns(ride("HOME", "B", "10:05"));
        expect(timetable.patterns).toMatchObject([
            { routeId: null, direction: null },
        ]);
        expect(reach(timetable)).toEqual({ B: 900 });
    });

    test.each([
        ["another service", { service: "SU" }],
        ["no patterns", { patterns: [] }],
        ["a partial call", { patterns: [[[1, 0], [0]]] }],
        ["a negative run", { patterns: [[[1, 0, 0, 18, -1, 0], [0]]] }],
        ["a fractional dwell", { patterns: [[[1, 0, 0.5, 18, 1, 0], [0]]] }],
        ["an unknown platform", { patterns: [[[400, 0, 0], [0]]] }],
        ["no starts", { patterns: [[[1, 0, 0], []]] }],
        ["patterns that aren't a list", { patterns: {} }],
        [
            "a clock that overflows",
            { patterns: [[[1, 2 ** 31 - 1, 0, 18, 1, 0], [0]]] },
        ],
        [
            "a start that overflows on the next date",
            { patterns: [[[1, 0, 0], [2 ** 31 - 1]]] },
        ],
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
        ["a route but no direction", { patterns: [[[1, 0, 0], [0], "103W"]] }],
        [
            "a route the catalog doesn't list",
            { patterns: [[[1, 0, 0], [0], "NOPE", 0]] },
        ],
        ["a numeric route", { patterns: [[[1, 0, 0], [0], 15, 0]] }],
        ["a direction but no route", { patterns: [[[1, 0, 0], [0], null, 0]] }],
        [
            "a direction other than 0 or 1",
            { patterns: [[[1, 0, 0], [0], "103W", 2]] },
        ],
        ["a text direction", { patterns: [[[1, 0, 0], [0], "103W", "0"]] }],
    ])("rejects a service with %s", async (_, change) => {
        respond = (url) =>
            Response.json(file(url, url.includes("service-") ? change : {}));
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow();
    });

    test.each([
        ["no latitude", ["X", null, LNG]],
        ["a text longitude", ["X", 39.7, "-105"]],
        ["a latitude off the globe", ["X", 397, LNG]],
        ["a numeric id", [7, 39.7, LNG, "STATION"]],
    ])("rejects a platform with %s", async (_, row) => {
        respond = (url) =>
            Response.json(
                file(
                    url,
                    url.includes("platforms")
                        ? { platforms: [...PLATFORMS, row] }
                        : {},
                ),
            );
        await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow(
            "Malformed timetable platform",
        );
    });

    test.each([null, [], "times"])(
        "rejects a file that holds %j",
        async (body) => {
            respond = () => Response.json(body);
            await expect(loadTimetable(catalog, SATURDAY)).rejects.toThrow(
                "not a timetable",
            );
        },
    );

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

    test("connects light rail at Union Station to the A Line in both directions", async () => {
        const day = serviceDay(catalog, "2026-12-28");
        const timetable = await loadTimetable(catalog, day);
        const from = (id: string, hour: number) => {
            const origin = day.stops.find((stop) => stop.id === id);
            if (!origin) throw new Error(`Missing stop ${id}`);
            return reachableStops(timetable, {
                origin,
                departureMinutes: hour * 60,
                hidingMinutes: 60,
            });
        };
        const fromBallArena = from("34110", 10);
        expect(fromBallArena.get("34501")).toBe(28 * 60);
        expect(fromBallArena.get(AIRPORT)).toBe(52 * 60);
        expect(from("34501", 14).has("33723")).toBe(true);
    });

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

    test.each([
        ["2026-12-19", "2026-12-18"],
        ["2026-12-26", "2026-12-25"],
        ["2027-01-03", "2027-01-02"],
    ])(
        "at 12:15 a.m. on %s rides the last trips of %s",
        async (date, previous) => {
            const day = serviceDay(catalog, date);
            const window = suggestionWindow(15, 60);
            const reached = reachableStops(
                await loadTimetable(catalog, day, { window }),
                { origin: UNION, departureMinutes: 15, hidingMinutes: 60 },
            );
            const lastTrips = reachableStops(
                await loadTimetable(catalog, serviceDay(catalog, previous)),
                { origin: UNION, departureMinutes: 1455, hidingMinutes: 60 },
            );
            const eligible = new Set(day.stops.map((stop) => stop.id));
            expect(reached.size).toBeGreaterThan(100);
            expect(reached).toEqual(
                new Map([...lastTrips].filter(([id]) => eligible.has(id))),
            );
        },
    );

    test("names a line and direction for every trip", async () => {
        const { patterns } = await loadTimetable(catalog, {
            ...SATURDAY,
            serviceIds: catalog.services.map(({ id }) => id),
        });
        expect(new Set(patterns.map(({ routeId }) => routeId))).toEqual(
            new Set(catalog.routeById.keys()),
        );
        expect(new Set(patterns.map(({ direction }) => direction))).toEqual(
            new Set([0, 1]),
        );
    });

    test("runs the W Line every 15 minutes each way at Decatur-Federal", async () => {
        const { patterns, platforms } = await loadTimetable(catalog, SATURDAY);
        const departures = (direction: 0 | 1) =>
            patterns
                .filter(
                    (row) =>
                        row.routeId === "103W" && row.direction === direction,
                )
                .flatMap((row) =>
                    [...row.platforms].flatMap((platform, call) =>
                        platforms[platform].stopId === "34232"
                            ? [...row.starts].map(
                                  (start) => start + row.departures[call],
                              )
                            : [],
                    ),
                )
                .filter((time) => time >= at("10:00") && time < at("11:00"))
                .sort((a, b) => a - b);
        expect(departures(0)).toEqual(
            ["10:09:30", "10:24:30", "10:39:30", "10:54:30"].map(at),
        );
        expect(departures(1)).toEqual(
            ["10:03", "10:18", "10:33", "10:48"].map(at),
        );
    });

    test("ends every trip by 4 a.m. on the next date", () => {
        for (const { id } of catalog.services) {
            const { patterns }: { patterns: [number[], number[]][] } =
                JSON.parse(readPublic(`/live/times/service-${id}.json`));
            const ends = patterns.map(([calls, starts]) =>
                calls.reduce(
                    (end, value, i) => (i % 3 === 0 ? end : end + value),
                    starts[starts.length - 1],
                ),
            );
            expect(Math.max(...ends)).toBeLessThanOrEqual(at("28:00"));
        }
    });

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
