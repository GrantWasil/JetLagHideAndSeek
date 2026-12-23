import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test, vi } from "vitest";

import { MEDIUM_BOUNDARY, type Ring, SMALL_BOUNDARY } from "@/live/board";
import type { TransitLine } from "@/live/lines";
import {
    analyzeService,
    type LineService,
    type ReachProfile,
    type StopService,
} from "@/live/setup/service";
import {
    frequencyBand,
    insideBorder,
    leastFrequentByStop,
    reachBand,
    tallyReach,
} from "@/live/setup/service-map";
import { loadTimetable } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const LINES_URL = "/live/denver-lines.json";
const readPublic = (path: string) =>
    readFileSync(new URL(`../public-live${path}`, import.meta.url), "utf8");
const SHA = "a".repeat(64);

const FRIDAY = "2027-01-01";
const SATURDAY = "2027-01-02";
const SUNDAY = "2027-01-03";
const [SA, SU, DAILY] = [1, 2, 3];
const catalog = parseCatalog({
    format: "rtd-live-catalog",
    schema: 1,
    feedVersion: "test-1",
    validFrom: SATURDAY,
    validTo: "2027-01-31",
    timezone: "America/Denver",
    source: { url: "https://example.com/feed.zip", sha256: SHA },
    services: [
        ["SA", "0000010", SATURDAY, "2027-01-31", [], []],
        ["SU", "0000001", SATURDAY, "2027-01-31", [], []],
    ],
    serviceSets: [[], [0], [1], [0, 1]],
    routes: [
        ["DAY", "1", "Every day", "bus", ""],
        ["FORK", "2", "Saturday branch", "bus", ""],
        ["OWL", "3", "Saturday only", "bus", ""],
        ["LOST", "4", "Not on the line map", "bus", ""],
    ],
    stops: [
        [
            "MAIN",
            "Main",
            39.7,
            -105,
            "bus",
            "",
            [0, DAILY, DAILY, 1, DAILY, DAILY, 3, DAILY, DAILY],
        ],
        ["OAK", "Oak", 39.71, -105, "bus", "", [0, DAILY, DAILY, 1, SU, SU]],
        ["ELM", "Elm", 39.72, -105, "bus", "", [1, SA, SA]],
        ["OWLS", "Owl", 39.73, -105, "bus", "", [2, SA, SA]],
    ],
});
const path = (north: number) => [3970000, -10500000, north, 0];
const drawn = (north: number) => [
    [39.7, -105],
    [(3970000 + north) / 100_000, -105],
];
const linesFile = {
    format: "denver-lines",
    schema: 1,
    feedVersion: "test-1",
    sha256: SHA,
    lines: [
        ["DAY", [[["SA", "SU"], path(1000)]], []],
        [
            "FORK",
            [
                [["SA", "SU"], path(500)],
                [["SU"], path(1000)],
                [["SA"], path(2000)],
            ],
            [],
        ],
        ["OWL", [[["SA"], path(3000)]], []],
    ],
};

function point(stopId: string, change: Partial<StopService> = {}): StopService {
    return {
        stopId,
        direction: 0,
        count: 1,
        typicalMinutes: null,
        longestMinutes: 60,
        ...change,
    };
}
function service(routeId: string, ...points: StopService[]): LineService {
    return { routeId, typicalMinutes: null, longestMinutes: 60, points };
}
const line = (routeId: string, ...stopIds: string[]) =>
    service(routeId, ...stopIds.map((id) => point(id)));

const requests: string[] = [];
let respond: (url: string) => Response;
let loadServiceLines: typeof import("@/live/setup/service-map").loadServiceLines;

beforeEach(async () => {
    requests.length = 0;
    respond = () => Response.json(linesFile);
    vi.stubGlobal("fetch", async (url: string) => {
        requests.push(url);
        return respond(url);
    });
    vi.resetModules();
    ({ loadServiceLines } = await import("@/live/setup/service-map"));
});

const stopIds = (shape?: TransitLine) => shape?.stops.map(({ id }) => id);

describe("loadServiceLines", () => {
    test("uses only the date's shapes when they serve every stop", async () => {
        const shapes = await loadServiceLines(catalog, SUNDAY, [
            line("DAY", "MAIN", "OAK"),
            line("FORK", "MAIN", "OAK"),
        ]);
        expect([...shapes.keys()]).toEqual(["DAY", "FORK"]);
        expect(shapes.get("FORK")?.paths).toEqual([drawn(500), drawn(1000)]);
        expect(stopIds(shapes.get("FORK"))).toEqual(["MAIN", "OAK"]);
        expect(requests).toEqual([LINES_URL]);
    });

    test("adds the night before for a late branch, each path once", async () => {
        const shapes = await loadServiceLines(catalog, SUNDAY, [
            line("DAY", "MAIN"),
            line("FORK", "MAIN", "ELM"),
        ]);
        const fork = shapes.get("FORK");
        expect(fork?.paths).toEqual([drawn(500), drawn(1000), drawn(2000)]);
        expect(stopIds(fork)?.sort()).toEqual(["ELM", "MAIN", "OAK"]);
        expect(shapes.get("DAY")?.paths).toEqual([drawn(1000)]);
    });

    test("finds a line that ran only the night before", async () => {
        const shapes = await loadServiceLines(catalog, SUNDAY, [
            line("OWL", "OWLS"),
        ]);
        expect(shapes.get("OWL")?.paths).toEqual([drawn(3000)]);
        expect(stopIds(shapes.get("OWL"))).toEqual(["OWLS"]);
    });

    test("leaves out a line without a shape and keeps the rest", async () => {
        const known = await loadServiceLines(catalog, SUNDAY, [
            line("LOST", "MAIN"),
            line("DAY", "MAIN"),
        ]);
        expect([...known.keys()]).toEqual(["DAY"]);
        const lost = [line("LOST", "MAIN")];
        expect((await loadServiceLines(catalog, SUNDAY, lost)).size).toBe(0);
        const firstDate = await loadServiceLines(catalog, SATURDAY, [
            line("DAY", "MAIN", "NOWHERE"),
        ]);
        expect(stopIds(firstDate.get("DAY"))).toEqual(["MAIN", "OAK"]);
        const unscheduled = [line("GONE", "MAIN")];
        for (const date of [SATURDAY, SUNDAY])
            expect(
                (await loadServiceLines(catalog, date, unscheduled)).size,
            ).toBe(0);
    });

    test("needs no file when the area has no lines", async () => {
        expect((await loadServiceLines(catalog, SUNDAY, [])).size).toBe(0);
        expect(requests).toEqual([]);
    });

    test.each([
        ["the line map is down", () => new Response("", { status: 503 })],
        [
            "the line map is from another schedule",
            () => Response.json({ ...linesFile, feedVersion: "test-0" }),
        ],
    ])("fails when %s, then loads on a retry", async (_, broken) => {
        for (const lines of [
            [line("FORK", "ELM"), line("OWL", "OWLS")],
            [line("OWL", "OWLS")],
        ]) {
            let failed = false;
            respond = () => {
                if (failed) return Response.json(linesFile);
                failed = true;
                return broken();
            };
            vi.resetModules();
            const { loadServiceLines } = await import(
                "@/live/setup/service-map"
            );
            await expect(
                loadServiceLines(catalog, SUNDAY, lines),
            ).rejects.toThrow();
            const shapes = await loadServiceLines(catalog, SUNDAY, lines);
            expect(shapes.size).toBe(lines.length);
        }
    });

    test.each([
        ["the date", ["XX"]],
        ["the night before", ["SU", "XX"]],
    ])(
        "fails when one line's data is broken for %s, then loads on a retry",
        async (_, services) => {
            const [day] = linesFile.lines;
            const fork = ["FORK", [[services, path(500)]], []];
            const lines = [line("DAY", "MAIN"), line("FORK", "MAIN", "ELM")];
            respond = () => Response.json({ ...linesFile, lines: [day, fork] });
            await expect(
                loadServiceLines(catalog, SUNDAY, lines),
            ).rejects.toThrow();
            respond = () => Response.json(linesFile);
            const shapes = await loadServiceLines(catalog, SUNDAY, lines);
            expect([...shapes.keys()]).toEqual(["DAY", "FORK"]);
            expect(stopIds(shapes.get("FORK"))).toContain("ELM");
        },
    );

    test("rejects a date outside the schedule", async () => {
        await expect(
            loadServiceLines(catalog, FRIDAY, [line("DAY", "MAIN")]),
        ).rejects.toThrow();
    });

    test("leaves the catalog's cached day alone", async () => {
        const day = serviceDay(catalog, "2027-01-10");
        await loadServiceLines(catalog, SUNDAY, [line("FORK", "ELM")]);
        expect(catalog.currentDay).toBe(day);
    });
});

describe("the published schedule", () => {
    const real = parseCatalog(
        JSON.parse(readPublic("/live/denver-transit.json")),
    );

    test.each<[string, number, number, string, Ring, number]>([
        ["2026-12-25", 510, 630, "medium", MEDIUM_BOUNDARY, 82],
        ["2026-12-26", 600, 720, "small", SMALL_BOUNDARY, 56],
        ["2026-12-26", 600, 720, "medium", MEDIUM_BOUNDARY, 87],
        ["2026-12-23", 977, 1097, "medium", MEDIUM_BOUNDARY, 108],
        ["2027-01-03", 2, 122, "medium", MEDIUM_BOUNDARY, 84],
        ["2027-01-04", 480, 600, "medium", MEDIUM_BOUNDARY, 106],
    ])(
        "%s from minute %i to %i places every stop of every line (%s)",
        async (date, startMinute, endMinute, _, boundary, count) => {
            respond = (url) => new Response(readPublic(url));
            const timetable = await loadTimetable(
                real,
                serviceDay(real, date),
                { window: { startMinute, endMinute } },
            );
            const { lines } = analyzeService(timetable, {
                date,
                startMinute,
                endMinute,
                boundary,
                hidingMinutes: 30,
                stopIds: [],
            });
            requests.length = 0;
            const shapes = await loadServiceLines(real, date, lines);
            expect(requests).toEqual([LINES_URL]);
            expect(lines).toHaveLength(count);
            const unplaced = lines.flatMap(({ routeId, points }) => {
                const known = new Set(stopIds(shapes.get(routeId)));
                return points
                    .filter(({ stopId }) => !known.has(stopId))
                    .map(({ stopId }) => `${routeId} ${stopId}`);
            });
            expect(unplaced).toEqual([]);
            const undrawn = [...shapes.values()].filter(
                ({ paths }) =>
                    !paths.some((path) => insideBorder(path, boundary).length),
            );
            expect(undrawn).toEqual([]);
        },
    );
});

describe("frequencyBand", () => {
    test.each([
        [1, "Up to 10 min"],
        [10, "Up to 10 min"],
        [10.5, "Up to 15 min"],
        [15, "Up to 15 min"],
        [15.5, "Up to 30 min"],
        [30, "Up to 30 min"],
        [30.5, "Over 30 min"],
        [600, "Over 30 min"],
    ])("puts a typical gap of %d min in '%s'", (typicalMinutes, label) => {
        const stop = point("A", { count: 2, typicalMinutes });
        expect(frequencyBand(stop).label).toBe(label);
        expect(
            frequencyBand({ ...service("1", stop), typicalMinutes }).label,
        ).toBe(label);
    });

    test("keeps a single trip apart from no trips", () => {
        const none = point("B", { count: 0 });
        expect(frequencyBand(point("A")).label).toBe("Rare");
        expect(frequencyBand(none).label).toBe("No trips");
        expect(frequencyBand(service("1", none, point("A"))).label).toBe(
            "Rare",
        );
        expect(frequencyBand(service("1", none, none)).label).toBe("No trips");
    });

    test("bands a line by its own typical gap, not by its best stop", () => {
        const typical = { count: 8, typicalMinutes: 15 };
        const branch = { count: 4, typicalMinutes: 30 };
        const west = {
            ...service("W", point("A", typical), point("B", branch)),
            typicalMinutes: 30,
        };
        expect(frequencyBand(west).label).toBe("Up to 30 min");
        expect(west.points.map((stop) => frequencyBand(stop).label)).toEqual([
            "Up to 15 min",
            "Up to 30 min",
        ]);
    });
});

describe("a stop's reach", () => {
    const [always, twice, once] = [1, 2, 4];
    const profile: ReachProfile = {
        startMinute: 600,
        stopIds: ["ALWAYS", "TWICE", "ONCE", "NEVER"],
        hits: Uint16Array.of(4, 2, 1, 0),
        counts: Uint16Array.of(2, 1, 2, 2),
        reached: Uint8Array.of(
            always | once,
            always,
            always | twice,
            always | twice,
        ),
    };
    const bands = (departure: number | null) => {
        const { hits, total } = tallyReach(profile, departure);
        return profile.stopIds.map((id) => {
            const count = hits.get(id) ?? 0;
            return [count, total, reachBand(count, total).label];
        });
    };

    test("counts every departure minute, some or none", () => {
        expect(bands(null)).toEqual([
            [4, 4, "Every"],
            [2, 4, "Some"],
            [1, 4, "Some"],
            [0, 4, "None"],
        ]);
    });

    test("at one minute is only yes or no", () => {
        expect(bands(600)).toEqual([
            [1, 1, "Every"],
            [0, 1, "None"],
            [1, 1, "Every"],
            [0, 1, "None"],
        ]);
        expect(bands(603).map(([count]) => count)).toEqual([1, 1, 0, 0]);
        expect(() => tallyReach(profile, 604)).toThrow(RangeError);
    });
});

test("a stop shows its less frequent direction, in either order", () => {
    const out = (change: Partial<StopService>) => point("A", change);
    const back = (change: Partial<StopService>) =>
        point("A", { direction: 1, ...change });
    const often = { count: 8, typicalMinutes: 15 };
    for (const [better, worse] of [
        [out(often), back({ count: 4, typicalMinutes: 30 })],
        [out({ count: 2, typicalMinutes: 90 }), back({ count: 1 })],
        [out({ count: 1 }), back({ count: 0 })],
        [out(often), back({ ...often, longestMinutes: 80 })],
    ]) {
        const other = point("B", often);
        for (const points of [
            [better, worse, other],
            [other, worse, better],
        ])
            expect(
                leastFrequentByStop(points).sort((a, b) =>
                    a.stopId < b.stopId ? -1 : 1,
                ),
            ).toEqual([worse, other]);
    }
});

describe("insideBorder", () => {
    const square: Ring = [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
        [0, 0],
    ];
    const at = (...lngs: number[]) =>
        lngs.map((lng): [number, number] => [1, lng]);

    test("keeps a path inside and drops one outside", () => {
        expect(insideBorder(at(1, 2, 3), square)).toEqual([at(1, 2, 3)]);
        expect(insideBorder(at(5, 6), square)).toEqual([]);
    });

    test("cuts where the path crosses the border", () => {
        expect(insideBorder(at(2, 6), square)).toEqual([at(2, 4)]);
        expect(insideBorder(at(-1, 2, 3, 5, 6), square)).toEqual([
            at(0, 2, 3, 4),
        ]);
        expect(insideBorder(at(-2, 6), square)).toEqual([at(0, 4)]);
    });

    test("cuts at a path point that lies on the border", () => {
        expect(insideBorder(at(2, 4, 6), square)).toEqual([at(2, 4)]);
        expect(insideBorder(at(6, 4, 2), square)).toEqual([at(4, 2)]);
    });

    test("splits a path that leaves and comes back", () => {
        const notch: Ring = [
            [0, 0],
            [4, 0],
            [4, 4],
            [3, 4],
            [3, 0.5],
            [1, 0.5],
            [1, 4],
            [0, 4],
            [0, 0],
        ];
        expect(insideBorder(at(0.5, 3.5), notch)).toEqual([
            at(0.5, 1),
            at(3, 3.5),
        ]);
    });
});
