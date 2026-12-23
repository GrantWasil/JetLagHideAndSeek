import { readFileSync } from "node:fs";
import { serialize } from "node:v8";

import { beforeEach, describe, expect, test, vi } from "vitest";

import {
    MEDIUM_BOUNDARY,
    type Ring,
    SIZE_GUIDANCE,
    SMALL_BOUNDARY,
    starterSetup,
} from "@/live/board";
import { stopsInside } from "@/live/setup/draft";
import {
    analyzeService,
    reachAt,
    type ReachProfile,
    type ServiceQuery,
} from "@/live/setup/service";
import { suggestStops } from "@/live/setup/suggest";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { parseCatalog, serviceDay } from "@/live/transit";

const PUBLIC = new URL("../public-live", import.meta.url);
const readPublic = (path: string) =>
    readFileSync(PUBLIC.pathname + path, "utf8");
const catalog = parseCatalog(
    JSON.parse(readPublic("/live/denver-transit.json")),
);

let respond: (url: string) => Response;

beforeEach(() => {
    respond = (url) => new Response(readPublic(url));
    vi.stubGlobal("fetch", async (url: string) => respond(url));
});

const PLATFORMS: [string, number, number, string?][] = [
    ["MAIN", 39.7, -105],
    ["OAK", 39.71, -105],
    ["TRACK1", 39.72, -105, "STATION"],
    ["TRACK2", 39.7202, -105, "STATION"],
    ["AWAY", 39.9, -105],
];
const BORDER: Ring = [
    [-105.1, 39.6],
    [-104.9, 39.6],
    [-104.9, 39.8],
    [-105.1, 39.8],
    [-105.1, 39.6],
];

const BOARD = 1;
const ALIGHT = 2;
const BOTH = 3;
type Call = [stop: string, flags: number, run?: number];

function at(clock: string): number {
    const [hours, minutes] = clock.split(":").map(Number);
    return hours * 60 + minutes;
}

function trips(
    line: [routeId?: string, direction?: number | null],
    calls: Call[],
    ...starts: string[]
) {
    return [
        calls.flatMap(([stop, flags, run = 0]) => [
            PLATFORMS.findIndex(([id]) => id === stop) * 4 + flags,
            run * 60,
            0,
        ]),
        starts.map((start) => at(start) * 60),
        ...line,
    ];
}

type Rows = ReturnType<typeof trips>[];
const IDLE = trips(["A", 0], [["AWAY", BOARD]], "12:00");
const SATURDAY = "2026-12-19";

interface Case {
    /** Rows of the Saturday, Friday and Sunday schedules. */
    saturday?: Rows;
    friday?: Rows;
    sunday?: Rows;
    from?: string;
    to?: string;
    query?: Partial<ServiceQuery>;
}

async function analyze({
    saturday = [IDLE],
    friday = [IDLE],
    sunday = [IDLE],
    from = "10:00",
    to = "12:00",
    query: change,
}: Case) {
    respond = (url) => {
        const service = /service-(.*)\.json$/.exec(url)?.[1];
        const schedule = service?.slice(0, 2) ?? "";
        const patterns = { SA: saturday, WK: friday, SU: sunday }[schedule];
        return Response.json({
            format: "denver-timetable",
            schema: 1,
            feedVersion: catalog.feedVersion,
            sha256: catalog.source.sha256,
            ...(service
                ? { service, patterns: patterns ?? [IDLE] }
                : { platforms: PLATFORMS }),
        });
    };
    const query: ServiceQuery = {
        date: SATURDAY,
        startMinute: at(from),
        endMinute: at(to),
        boundary: BORDER,
        hidingMinutes: 30,
        stopIds: [],
        ...change,
    };
    const day = serviceDay(catalog, SATURDAY);
    const [template] = day.stops;
    const timetable = await loadTimetable(
        catalog,
        {
            ...day,
            stops: PLATFORMS.map(([id, , , station = id]) => ({
                ...template,
                id: station,
            })),
        },
        {
            window: {
                startMinute: query.startMinute,
                endMinute: query.endMinute + query.hidingMinutes,
            },
        },
    );
    return analyzeService(timetable, query);
}

/** Each stop and direction as [pickups, typical gap, longest gap]. */
async function pointsOf(input: Case, routeId = "103W") {
    const { lines } = await analyze(input);
    const line = lines.find((line) => line.routeId === routeId);
    return (
        line &&
        Object.fromEntries(
            line.points.map((point) => [
                `${point.stopId} ${point.direction}`,
                [point.count, point.typicalMinutes, point.longestMinutes],
            ]),
        )
    );
}

describe("scheduled pickups", () => {
    test("counts pickups inside the border and ignores drop-off-only calls", async () => {
        const points = await pointsOf({
            saturday: [
                trips(
                    ["103W", 0],
                    [
                        ["AWAY", BOARD],
                        ["MAIN", BOTH, 5],
                        ["OAK", ALIGHT, 5],
                        ["TRACK2", 0, 5],
                        ["TRACK1", BOARD, 5],
                    ],
                    "10:00",
                    "10:30",
                    "11:00",
                ),
            ],
        });
        expect(points).toEqual({
            "MAIN 0": [3, 30, 55],
            "STATION 0": [3, 30, 40],
        });
    });

    test("keeps opposite directions and other lines apart", async () => {
        const saturday = [
            trips(["103W", 0], [["MAIN", BOARD]], "10:00", "11:00"),
            trips(["103W", 1], [["MAIN", BOARD]], "10:30", "11:30"),
            trips(["A", 1], [["MAIN", BOARD]], "10:15", "10:45"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [2, 60, 60],
            "MAIN 1": [2, 60, 60],
        });
        expect(await pointsOf({ saturday }, "A")).toEqual({
            "MAIN 1": [2, 30, 75],
        });
    });

    test("shows a branch with half the trunk's service", async () => {
        const saturday = [
            trips(
                ["103W", 1],
                [
                    ["MAIN", BOARD],
                    ["OAK", BOARD, 5],
                    ["TRACK1", BOARD, 5],
                ],
                "10:00",
                "10:30",
                "11:00",
                "11:30",
            ),
            trips(
                ["103W", 1],
                [
                    ["MAIN", BOARD],
                    ["OAK", BOARD, 5],
                ],
                "10:15",
                "10:45",
                "11:15",
                "11:45",
            ),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 1": [8, 15, 15],
            "OAK 1": [8, 15, 15],
            "STATION 1": [4, 30, 30],
        });
        const [line] = (await analyze({ saturday })).lines;
        expect(line).toMatchObject({ typicalMinutes: 15, longestMinutes: 30 });
    });

    test("counts simultaneous pickups once, also from two tracks of a station", async () => {
        const points = await pointsOf({
            saturday: [
                trips(["103W", 0], [["TRACK1", BOARD]], "10:20", "11:00"),
                trips(["103W", 0], [["TRACK2", BOARD]], "10:20", "10:40"),
                trips(
                    ["103W", 0],
                    [
                        ["AWAY", BOARD],
                        ["TRACK1", BOARD, 10],
                    ],
                    "10:30",
                ),
            ],
        });
        expect(points).toEqual({ "STATION 0": [3, 20, 60] });
    });

    test("includes a pickup at the start, excludes one at the end and measures both edges", async () => {
        const saturday = [
            trips(
                ["103W", 0],
                [["MAIN", BOARD]],
                "9:59",
                "10:00",
                "10:10",
                "12:00",
            ),
            trips(["103W", 1], [["MAIN", BOARD]], "11:20", "11:30"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [2, 10, 110],
            "MAIN 1": [2, 10, 80],
        });
    });

    test("takes the middle of uneven gaps", async () => {
        const saturday = [
            trips(
                ["103W", 0],
                [["MAIN", BOARD]],
                "10:00",
                "10:10",
                "10:30",
                "11:40",
            ),
            trips(["103W", 1], [["MAIN", BOARD]], "10:00", "10:10", "10:40"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [4, 20, 70],
            "MAIN 1": [3, 20, 80],
        });
    });

    test("gives one pickup no typical gap and lists a direction with none", async () => {
        const saturday = [
            trips(["103W", 0], [["MAIN", BOARD]], "11:00"),
            trips(["103W", 1], [["MAIN", BOARD]], "8:00", "14:00", "24:30"),
            trips(["103W", 1], [["OAK", BOARD]], "24:30"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [1, null, 60],
            "MAIN 1": [0, null, 120],
            "OAK 1": [0, null, 120],
        });
    });

    test("measures a window shorter than the gap between vehicles", async () => {
        const saturday = [
            trips(["103W", 0], [["MAIN", BOARD]], "10:00", "10:15", "10:30"),
        ];
        const during = (from: string, to: string) =>
            pointsOf({ saturday, from, to });
        expect(await during("10:01", "10:02")).toEqual({
            "MAIN 0": [0, null, 1],
        });
        expect(await during("10:15", "10:16")).toEqual({
            "MAIN 0": [1, null, 1],
        });
    });

    test.each([
        ["12:00", "12:00"],
        ["22:00", "2:00"],
        ["22:00", "24:01"],
        ["-1:00", "2:00"],
        ["10:00.5", "12:00"],
        ["10:00", "11:59.5"],
    ])("rejects hours from %s to %s", async (from, to) => {
        await expect(analyze({ from, to })).rejects.toThrow(RangeError);
    });
});

describe("a line's summary", () => {
    const everyTen = ["10:00", "10:10", "10:20"];

    test("reports no typical gap when half of its stops are sparse", async () => {
        const typicalWith = async (...oak: string[]) => {
            const { lines } = await analyze({
                saturday: [
                    trips(["103W", 0], [["MAIN", BOARD]], ...everyTen),
                    trips(["103W", 1], [["MAIN", BOARD]], ...everyTen),
                    trips(["103W", 0], [["OAK", BOARD]], ...oak),
                    trips(["103W", 1], [["OAK", BOARD]], "10:00"),
                ],
            });
            return lines[0].typicalMinutes;
        };
        expect(await typicalWith("10:00", "10:30")).toBe(30);
        expect(await typicalWith("10:00")).toBeNull();
    });

    test("sorts by typical gap, then longest gap, then sparse, then none", async () => {
        const main: Call[] = [["MAIN", BOARD]];
        const saturday = [
            trips(["52", 0], main, "8:00"),
            trips(["16", 0], main, "10:00"),
            trips(["15", 0], main, "11:00"),
            trips(["A", 0], main, "10:40", "11:00", "11:20"),
            trips(["0", 0], main, "10:00", "10:20", "10:40", "11:00"),
            trips(["103W", 0], main, "10:40", "11:00", "11:20"),
            trips(["100", 0], main, "11:40", "11:50"),
        ];
        const order = async (rows: Rows) =>
            (await analyze({ saturday: rows })).lines.map(
                (line) => line.routeId,
            );
        const expected = ["100", "103W", "A", "0", "15", "16", "52"];
        expect(await order(saturday)).toEqual(expected);
        expect(await order(saturday.reverse())).toEqual(expected);
    });
});

describe("trips around midnight", () => {
    const friday = [
        trips(["103W", 0], [["MAIN", BOARD]], "23:50", "24:10", "24:40"),
        trips(["103W", 1], [["OAK", BOARD]], "12:00", "24:50"),
        trips(["A", 0], [["MAIN", BOARD]], "12:00", "23:00"),
    ];
    const saturday = [
        trips(["103W", 0], [["MAIN", BOARD]], "5:00", "23:55", "24:10"),
        trips(["103W", 1], [["MAIN", BOARD]], "24:20"),
    ];
    const sunday = [
        trips(["103W", 0], [["MAIN", BOARD]], "5:00", "23:50"),
        trips(["15", 0], [["MAIN", BOARD]], "5:00"),
    ];

    test("counts the previous date's last pickups after midnight", async () => {
        const during = (from: string, to: string) =>
            analyze({ friday, saturday, sunday, from, to });
        const { lines } = await during("0:00", "1:00");
        expect(lines.map((line) => line.routeId)).toEqual(["103W"]);
        expect(lines[0].points).toEqual([
            {
                stopId: "MAIN",
                direction: 0,
                count: 2,
                typicalMinutes: 30,
                longestMinutes: 30,
            },
            {
                stopId: "OAK",
                direction: 1,
                count: 1,
                typicalMinutes: null,
                longestMinutes: 50,
            },
            {
                stopId: "MAIN",
                direction: 1,
                count: 0,
                typicalMinutes: null,
                longestMinutes: 60,
            },
        ]);
    });

    test("lists nothing from a neighboring date that has no pickup in the hours", async () => {
        const during = (from: string, to: string) =>
            pointsOf({ friday, saturday, sunday, from, to });
        expect(await during("1:00", "3:00")).toEqual({
            "MAIN 0": [0, null, 120],
            "MAIN 1": [0, null, 120],
        });
        expect(await during("23:00", "24:00")).toEqual({
            "MAIN 0": [1, null, 55],
            "MAIN 1": [0, null, 60],
        });
        const { lines } = await analyze({
            friday,
            saturday,
            sunday,
            from: "23:00",
            to: "24:00",
        });
        expect(lines).toHaveLength(1);
    });

    test("lists the date's own trips no matter how early or late they start", async () => {
        const saturday = [
            trips(["103W", 0], [["MAIN", BOARD]], "1:30"),
            trips(["103W", 1], [["MAIN", BOARD]], "26:45"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [0, null, 120],
            "MAIN 1": [0, null, 120],
        });
    });

    test("lists the previous date's 2:45 a.m. trip only in hours that include it", async () => {
        const friday = [trips(["103W", 0], [["MAIN", BOARD]], "26:45")];
        const during = (from: string, to: string) =>
            pointsOf({ friday, from, to });
        expect(await during("2:00", "3:00")).toEqual({
            "MAIN 0": [1, null, 45],
        });
        expect(await during("0:00", "1:00")).toBeUndefined();
    });

    test("never lists the next date's trips, even one at 1:30 a.m.", async () => {
        const { lines } = await analyze({
            sunday: [trips(["103W", 0], [["MAIN", BOARD]], "1:30")],
            from: "23:00",
            to: "24:00",
        });
        expect(lines).toEqual([]);
    });
});

describe("rows without a line or direction", () => {
    const main: Call[] = [["MAIN", BOARD]];

    test.each([
        ["an older timetable", trips([], main, "10:00")],
        ["a blank direction", trips(["103W", null], main, "10:00")],
        ["service outside the hours", trips([], main, "8:00")],
    ])("fails for %s", async (_, row) => {
        await expect(analyze({ saturday: [row] })).rejects.toThrow(
            /line and direction/,
        );
    });

    test("ignores them where they can't change a count", async () => {
        const saturday = [
            trips([], [["AWAY", BOARD]], "10:00"),
            trips([], [["MAIN", ALIGHT]], "10:00"),
            trips(["103W", 0], main, "10:00"),
        ];
        expect(await pointsOf({ saturday })).toEqual({
            "MAIN 0": [1, null, 120],
        });
    });
});

const MAIN_STREET = { lat: 39.7, lng: -105 };
const toAway: Call[] = [
    ["MAIN", BOARD],
    ["AWAY", ALIGHT, 20],
];

describe("sampled departures", () => {
    const minutes = async (from: string, to: string) =>
        (
            await analyze({ from, to, query: { origin: MAIN_STREET } })
        ).samples.map((sample) => sample.departureMinutes - at(from));

    test("run every five minutes for up to two hours", async () => {
        expect(await minutes("10:00", "10:01")).toEqual([0]);
        expect(await minutes("10:00", "10:05")).toEqual([0]);
        expect(await minutes("10:00", "10:12")).toEqual([0, 5, 10]);
        expect(await minutes("10:03", "12:03")).toEqual(
            Array.from({ length: 24 }, (_, i) => i * 5),
        );
    });

    test.each([
        ["10:00", "12:01"],
        ["9:30", "17:00"],
        ["0:00", "24:00"],
    ])("spread 24 over %s to %s", async (from, to) => {
        const departures = await minutes(from, to);
        const length = at(to) - at(from);
        expect(departures).toHaveLength(24);
        expect(departures[0]).toBe(0);
        departures.forEach((minute, i) => {
            expect(Number.isInteger(minute)).toBe(true);
            expect(minute).toBeGreaterThanOrEqual(
                Math.floor((i * length) / 24),
            );
            expect(minute).toBeLessThan(((i + 1) * length) / 24);
        });
    });

    test("don't keep step with an hourly bus", async () => {
        const hourly = (minute: string) =>
            Array.from({ length: 24 }, (_, hour) => `${hour}:${minute}`);
        for (const minute of ["00", "15", "30", "45"]) {
            const { samples } = await analyze({
                from: "0:00",
                to: "24:00",
                saturday: [
                    trips(
                        ["15", 0],
                        [
                            ["MAIN", BOARD],
                            ["AWAY", ALIGHT, 9],
                        ],
                        ...hourly(minute),
                    ),
                ],
                query: { origin: MAIN_STREET, stopIds: ["AWAY"] },
            });
            const reached = samples.filter((s) => s.reachedIds.length > 0);
            // Leaving 1 to 21 minutes before the bus works, so 21 of 60 do.
            expect(reached.length / 24).toBeGreaterThan(0.15);
            expect(reached.length / 24).toBeLessThan(0.55);
        }
    });
});

describe("reach from a start", () => {
    test("lists the requested stops that each departure reaches", async () => {
        const { samples } = await analyze({
            to: "10:15",
            saturday: [
                trips(["15", 0], toAway, "10:06"),
                trips(
                    ["16", 0],
                    [
                        ["MAIN", BOARD],
                        ["TRACK1", ALIGHT, 5],
                        ["OAK", ALIGHT, 5],
                    ],
                    "10:03",
                    "10:12",
                ),
            ],
            query: {
                origin: MAIN_STREET,
                stopIds: ["STATION", "MAIN", "AWAY"],
            },
        });
        expect(samples).toEqual([
            { departureMinutes: 600, reachedIds: ["STATION", "AWAY"] },
            { departureMinutes: 605, reachedIds: ["STATION", "AWAY"] },
            { departureMinutes: 610, reachedIds: ["STATION"] },
        ]);
    });

    test("gives the last departure its full hiding time", async () => {
        const { samples } = await analyze({
            to: "10:01",
            saturday: [trips(["15", 0], toAway, "10:10")],
            query: { origin: MAIN_STREET, stopIds: ["AWAY"] },
        });
        expect(samples).toEqual([
            { departureMinutes: 600, reachedIds: ["AWAY"] },
        ]);
    });

    test("rides the neighboring dates' trips around midnight", async () => {
        const reached = async (from: string, to: string, rows: Partial<Case>) =>
            (
                await analyze({
                    from,
                    to,
                    ...rows,
                    query: { origin: MAIN_STREET, stopIds: ["AWAY"] },
                })
            ).samples.map((sample) => sample.reachedIds);
        expect(
            await reached("23:59", "24:00", {
                sunday: [trips(["15", 0], toAway, "0:05")],
            }),
        ).toEqual([["AWAY"]]);
        expect(
            await reached("0:00", "0:01", {
                friday: [trips(["15", 0], toAway, "24:05")],
            }),
        ).toEqual([["AWAY"]]);
    });

    test("has no samples or profile without a start and still measures the lines", async () => {
        const report = await analyze({
            saturday: [trips(["15", 0], toAway, "10:10")],
            query: { stopIds: ["AWAY"] },
        });
        expect(report.samples).toEqual([]);
        expect(report.profile).toBeUndefined();
        expect(report.lines).toHaveLength(1);
    });
});

describe("reach at every departure minute", () => {
    async function profileOf(input: Case) {
        const query = { origin: MAIN_STREET, stopIds: ["AWAY"] };
        const { profile } = await analyze({
            ...input,
            query: { ...query, ...input.query },
        });
        if (!profile) throw new Error("The report has no profile");
        return profile;
    }
    const reachedIds = (profile: ReachProfile) =>
        Array.from(
            profile.counts,
            (_, i) => reachAt(profile, profile.startMinute + i).reachedIds,
        );

    test("finds the misses and the chances between samples", async () => {
        const input: Case = {
            to: "10:10",
            saturday: [
                trips(["15", 0], toAway, "10:01", "10:15"),
                trips(
                    ["16", 0],
                    [
                        ["MAIN", BOARD],
                        ["OAK", ALIGHT, 27],
                    ],
                    "10:04",
                ),
            ],
            query: {
                origin: MAIN_STREET,
                stopIds: ["OAK", "nowhere", "AWAY"],
            },
        };
        expect((await analyze(input)).samples).toEqual([
            { departureMinutes: 600, reachedIds: ["AWAY"] },
            { departureMinutes: 605, reachedIds: ["AWAY"] },
        ]);
        const profile = await profileOf(input);
        expect(profile.startMinute).toBe(600);
        expect(profile.stopIds).toEqual(["OAK", "nowhere", "AWAY"]);
        expect([...profile.hits]).toEqual([3, 0, 6]);
        expect([...profile.counts]).toEqual([1, 1, 1, 1, 0, 1, 1, 1, 1, 1]);
        expect(reachedIds(profile)).toEqual([
            ["AWAY"],
            ["OAK"],
            ["OAK"],
            ["OAK"],
            [],
            ["AWAY"],
            ["AWAY"],
            ["AWAY"],
            ["AWAY"],
            ["AWAY"],
        ]);
    });

    test("gives the last minute its full hiding time and leaves out the end", async () => {
        const profile = await profileOf({
            to: "10:03",
            saturday: [trips(["15", 0], toAway, "10:12")],
        });
        expect([...profile.hits]).toEqual([1]);
        expect([...profile.counts]).toEqual([0, 0, 1]);
        expect(reachAt(profile, 602)).toEqual({
            departureMinutes: 602,
            reachedIds: ["AWAY"],
        });
        for (const minute of [599, 603, 601.5, NaN])
            expect(() => reachAt(profile, minute)).toThrow(RangeError);
    });

    test("covers hours of one minute", async () => {
        const profile = await profileOf({
            to: "10:01",
            saturday: [trips(["15", 0], toAway, "10:01")],
        });
        expect([...profile.hits]).toEqual([1]);
        expect(reachedIds(profile)).toEqual([["AWAY"]]);
    });

    test("rides the neighboring dates' trips around midnight", async () => {
        const before = await profileOf({
            from: "23:50",
            to: "24:00",
            sunday: [trips(["15", 0], toAway, "0:05")],
        });
        expect([...before.counts]).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
        const after = await profileOf({
            from: "0:00",
            to: "0:10",
            friday: [trips(["15", 0], toAway, "24:05")],
        });
        expect([...after.counts]).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    });

    test.each<[string, number[], Case]>([
        ["no vehicle runs", [0], { saturday: [IDLE] }],
        ["there is no hiding time", [0], { query: { hidingMinutes: 0 } }],
        ["no stop is listed", [], { query: { stopIds: [] } }],
    ])("counts nothing when %s", async (_, hits, change) => {
        const profile = await profileOf({
            to: "10:03",
            saturday: [trips(["15", 0], toAway, "10:01", "10:05")],
            ...change,
        });
        expect([...profile.hits]).toEqual(hits);
        expect([...profile.counts]).toEqual([0, 0, 0]);
        expect(reachedIds(profile)).toEqual([[], [], []]);
    });

    test("sends 8,000 stops over a whole day in under 2 MB", async () => {
        const stopIds = Array.from({ length: 8000 }, (_, i) => `${10_000 + i}`);
        stopIds[7999] = "AWAY";
        const profile = await profileOf({
            from: "0:00",
            to: "24:00",
            saturday: [trips(["15", 0], toAway, "23:59")],
            query: { stopIds },
        });
        expect(profile.hits[7999]).toBe(10);
        expect(reachAt(profile, 1438).reachedIds).toEqual(["AWAY"]);
        expect(serialize(profile).byteLength).toBeLessThan(2_000_000);
    });

    test("refuses more stops than a count can hold", async () => {
        const stopIds = Array.from({ length: 65_536 }, () => "AWAY");
        await expect(
            profileOf({ to: "10:01", query: { stopIds } }),
        ).rejects.toThrow(RangeError);
    });
});

describe("the published timetable", () => {
    async function published(query: ServiceQuery) {
        const timetable = await loadTimetable(
            catalog,
            serviceDay(catalog, query.date),
            {
                window: {
                    startMinute: query.startMinute,
                    endMinute: query.endMinute + query.hidingMinutes,
                },
            },
        );
        return { timetable, report: analyzeService(timetable, query) };
    }

    test("shows the W Line every 15 minutes in town and every 30 in the west", async () => {
        const { report } = await published({
            date: "2026-12-26",
            startMinute: at("10:00"),
            endMinute: at("12:00"),
            boundary: MEDIUM_BOUNDARY,
            hidingMinutes: 60,
            stopIds: [],
        });
        const line = report.lines.find(({ routeId }) => routeId === "103W");
        expect(line).toMatchObject({ typicalMinutes: 15, longestMinutes: 30 });
        const named = (name: string) => {
            const stop = catalog.stops.find((stop) => stop.name === name);
            return line?.points
                .filter(({ stopId }) => stopId === stop?.id)
                .sort((a, b) => a.direction - b.direction)
                .map((point) => [
                    point.count,
                    point.typicalMinutes,
                    point.longestMinutes,
                ]);
        };
        expect(named("Lakewood-Wadsworth Station")).toEqual([
            [8, 15, 15],
            [8, 15, 15],
        ]);
        expect(named("Red Rocks College Station")).toEqual([
            [4, 30, 30],
            [4, 30, 30],
        ]);
    });

    test("reaches 33 of 100 suggested stops at every departure from Union Station", async () => {
        const date = "2026-12-26";
        const day = serviceDay(catalog, date);
        const { boundary, hidingMinutes, radiusMiles } = starterSetup(
            catalog,
            "small",
            date,
        );
        expect(boundary).toEqual(SMALL_BOUNDARY);
        const union = day.stops.find((stop) => stop.id === "33727");
        if (!union) throw new Error("Union Station is missing");
        const query = {
            date,
            startMinute: at("10:00"),
            endMinute: at("11:00"),
            boundary,
            hidingMinutes,
            stopIds: [] as string[],
            origin: { lat: union.lat, lng: union.lng },
        };
        const { timetable } = await published(query);
        const { ids } = suggestStops(
            {
                candidates: stopsInside(day.stops, boundary),
                boundary,
                radiusMiles,
                hidingMinutes,
                limit: SIZE_GUIDANCE.small.stops[1],
                start: {
                    kind: "fixed",
                    stop: union,
                    departureMinutes: query.startMinute,
                },
            },
            (reach) => reachableStops(timetable, reach),
        );
        const { samples } = analyzeService(timetable, {
            ...query,
            stopIds: ids,
        });
        expect(samples.map((sample) => sample.reachedIds.length)).toEqual([
            100, 55, 59, 64, 41, 53, 75, 41, 45, 60, 44, 59,
        ]);
        const always = ids.filter((id) =>
            samples.every((sample) => sample.reachedIds.includes(id)),
        );
        expect(always).toHaveLength(33);
    });

    test.each([
        {
            date: "2026-12-26",
            from: "10:00",
            to: "12:00",
            sampled: { every: 784, never: 1418 },
            allMinutes: { every: 683, never: 1256 },
            fewest: 2018,
            most: 2544,
        },
        {
            date: "2027-01-03",
            from: "0:00",
            to: "2:10",
            sampled: { every: 0, never: 4700 },
            allMinutes: { every: 0, never: 4679 },
            fewest: 0,
            most: 530,
        },
    ])(
        "finds what the samples miss from Union Station on $date from $from to $to",
        async ({ date, from, to, ...expected }) => {
            const { stops } = serviceDay(catalog, date);
            const origin = stops.find((stop) => stop.id === "33727");
            if (!origin) throw new Error("Union Station is missing");
            const query = {
                date,
                startMinute: at(from),
                endMinute: at(to),
                boundary: MEDIUM_BOUNDARY,
                hidingMinutes: 60,
                stopIds: stopsInside(stops, MEDIUM_BOUNDARY).map(
                    ({ id }) => id,
                ),
                origin,
            };
            const { timetable, report } = await published(query);
            const { samples, profile } = report;
            const summarize = (hits: number[], departures: number) => ({
                every: hits.filter((count) => count === departures).length,
                never: hits.filter((count) => count === 0).length,
            });

            const sampledHits = new Map(query.stopIds.map((id) => [id, 0]));
            for (const id of samples.flatMap((sample) => sample.reachedIds))
                sampledHits.set(id, (sampledHits.get(id) ?? 0) + 1);
            expect(
                summarize([...sampledHits.values()], samples.length),
            ).toEqual(expected.sampled);

            if (!profile) throw new Error("The report has no profile");
            const { hits, counts } = profile;
            expect(counts).toHaveLength(query.endMinute - query.startMinute);
            expect(summarize([...hits], counts.length)).toEqual(
                expected.allMinutes,
            );
            expect(Math.min(...counts)).toBe(expected.fewest);
            expect(Math.max(...counts)).toBe(expected.most);
            counts.forEach((_, i) => {
                const departureMinutes = query.startMinute + i;
                const reached = reachableStops(timetable, {
                    ...query,
                    departureMinutes,
                });
                expect(reachAt(profile, departureMinutes)).toEqual({
                    departureMinutes,
                    reachedIds: query.stopIds.filter((id) => reached.has(id)),
                });
            });
        },
    );
});
