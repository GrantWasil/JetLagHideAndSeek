import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
    type Board,
    createBoard,
    parseBoard,
    type Setup,
    starterSetup,
} from "@/live/board";
import {
    directorySchema,
    listingId,
    listingSchema,
    publicNameSchema,
} from "@/live/directory";
import {
    createDayBoard,
    createPlan,
    type DayInput,
    dayInputSchema,
    dayRefSchema,
    gamePlanSchema,
    MAX_PLAY_DAYS,
    type PlanInput,
    planInputSchema,
    playDaySchema,
    type SuggestionSettings,
} from "@/live/plan";
import { parseCatalog } from "@/live/transit";

const raw = JSON.parse(
    readFileSync("public-live/live/denver-transit.json", "utf8"),
);
const catalog = parseCatalog(raw);

const SAT = "2027-01-02";
const SUN = "2027-01-03";
const MON = "2027-01-04";
const ENDS_AFTER_SATURDAY = "101D";
const STARTS_ON_SUNDAY = "131";
const SATURDAY_ONLY_STOP = "11103";
const UNION = "33727";
const allRouteIds = catalog.routes.map((route) => route.id);
const hours = { startMinute: 9 * 60, endMinute: 17 * 60 };
const anyRoute: SuggestionSettings = {
    limit: 100,
    chosenRoutesOnly: false,
    start: "varied",
};

function small(overrides: Partial<Setup> = {}): Setup {
    return { ...starterSetup(catalog, "small", SAT), ...overrides };
}

const everyRoute = (overrides: Partial<Setup> = {}) =>
    small({ routeIds: allRouteIds, ...overrides });

const ids = (board: Board) => board.stops.map((stop) => stop.id);

function manualBoard(template: Setup, date: string): Board {
    const result = createBoard(catalog, { ...template, date });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.board;
}

function dayBoard(...args: Parameters<typeof createDayBoard>): Board {
    const result = createDayBoard(...args);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.board;
}

function dayIssues(...args: Parameters<typeof createDayBoard>) {
    const result = createDayBoard(...args);
    return result.ok
        ? []
        : result.issues.map(({ code, path }) => `${code} ${path}`);
}

function planned(template: Setup, input: PlanInput) {
    const result = createPlan(catalog, template, input);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result;
}

function planIssues(template: Setup, input: PlanInput) {
    const result = createPlan(catalog, template, input);
    return result.ok
        ? []
        : result.issues.map(({ code, path }) => `${code} ${path}`);
}

const GAME_ID = "0b6f1c2e-6a59-4c1f-9d7e-3a2b1c0d9e8f";
const TOKEN = "q7Zx0Vb3nR-kT2mY8cLw_5HsJ1dPfGe9uAoXiCrBt4E";

describe("public listing", () => {
    it.each([
        ["Sam & Ana's test game"],
        ["Round 2.0: Mines vs. D.U."],
        ["Denver-Hide-and-Seek-Saturday-2027"],
        ["Supercalifragilisticexpialidocious"],
        ["Búsqueda en Denver 🏔️"],
        ["Familia 👨‍👩‍👧"],
        ["بازی قطار دنور"],
        ["x".repeat(40)],
    ])("accepts the name %j as typed", (name) => {
        expect(publicNameSchema.parse(name)).toBe(name);
    });

    it("trims the name before it checks the length", () => {
        expect(publicNameSchema.parse(`  ${"x".repeat(40)}\n`)).toBe(
            "x".repeat(40),
        );
    });

    it.each([
        ["nothing", ""],
        ["only spaces", " \t\u00a0 "],
        ["only invisible letters", "\u3164\u2800\ufe0f"],
        ["only joiners", "\u200d\u200c"],
        ["41 characters", "x".repeat(41)],
        ["a line break", "Denver\ngame"],
        ["a control character", "Denver\u0007"],
        ["a direction override", "Denver \u202egnp.exe"],
        ["an isolate", "\u2066Denver\u2069"],
        ["a zero-width space", "Den\u200bver"],
        ["half a surrogate pair", "Denver \ud83c"],
        ["a team link", `https://denver.example/#join=${GAME_ID}`],
        ["a link with full-width punctuation", "https：／／denver"],
        ["a bare domain", "Join at evil.com now"],
        ["a domain split by a joiner", "evil.\u200dcom"],
        ["a domain with an ideographic dot", "evil。com"],
        ["a www host", "www.denver"],
        ["a game id", GAME_ID],
        ["a cut-off invite", `#join=${GAME_ID}`.slice(0, 40)],
        ["a cut-off token", TOKEN.slice(0, 40)],
        ["a token inside words", `key ${TOKEN.slice(0, 24)}`],
    ])("refuses a name with %s", (_, name) => {
        expect(publicNameSchema.safeParse(name).success).toBe(false);
    });

    it("identifies a game by the SHA-256 of its id only", async () => {
        expect(await listingId(GAME_ID)).toBe(
            "91af5675a517269b034c9c0b57c1cf10c0ca48d89b221cf3ccf8f66ee3dee304",
        );
    });

    it("carries a name and a coarse status and nothing else", async () => {
        const listing = {
            listingId: await listingId(GAME_ID),
            name: "Saturday test",
            status: "waiting",
        };
        for (const status of ["waiting", "playing", "between"]) {
            const games = [{ ...listing, status }];
            const page = { games, next: null };
            expect(directorySchema.parse(page)).toEqual(page);
        }
        expect(
            directorySchema.safeParse({ games: [], next: listing.listingId })
                .success,
        ).toBe(true);
        for (const leaky of [
            { ...listing, status: "hiding" },
            { ...listing, status: "seeking" },
            { ...listing, listingId: GAME_ID },
            { ...listing, name: "evil.com" },
            { ...listing, gameId: GAME_ID },
            { ...listing, updatedAt: 1 },
            { ...listing, date: "2027-01-02" },
        ]) {
            expect(listingSchema.safeParse(leaky).success).toBe(false);
        }
        for (const page of [
            { games: [] },
            { games: [], next: "" },
            { games: [], next: null, total: 0 },
        ]) {
            expect(directorySchema.safeParse(page).success).toBe(false);
        }
    });
});

describe("planned days on the wire", () => {
    const day = { date: SAT, ...hours };

    it("takes half-open Denver hours up to midnight", () => {
        for (const window of [
            hours,
            { startMinute: 0, endMinute: 1440 },
            { startMinute: 1439, endMinute: 1440 },
        ]) {
            const planned = { date: SAT, ...window };
            expect(playDaySchema.parse(planned)).toEqual(planned);
        }
    });

    it.each([
        ["no length", { startMinute: 600, endMinute: 600 }],
        ["an end before the start", { startMinute: 1020, endMinute: 540 }],
        ["an end past midnight", { endMinute: 1441 }],
        ["a negative start", { startMinute: -1 }],
        ["part of a minute", { startMinute: 540.5 }],
        ["a clock string", { startMinute: "09:00" }],
        ["a day that does not exist", { date: "2027-02-30" }],
        ["a date with a time", { date: "2027-01-02T00:00" }],
        ["an extra field", { timezone: "America/Denver" }],
    ])("refuses a day with %s", (_, change) => {
        for (const schema of [playDaySchema, dayInputSchema]) {
            expect(schema.safeParse({ ...day, ...change }).success).toBe(false);
        }
    });

    it("takes 1 to 900 distinct picks, or none for a manual day", () => {
        const picks = (count: number) => ({
            ...day,
            stopIds: Array.from({ length: count }, (_, i) => String(10000 + i)),
        });
        for (const valid of [day, picks(1), picks(900)]) {
            expect(dayInputSchema.parse(valid)).toEqual(valid);
        }
        for (const invalid of [
            picks(0),
            picks(901),
            { ...day, stopIds: [UNION, UNION] },
            { ...day, stopIds: [""] },
            { ...day, stopIds: [{ id: UNION, lat: 39.7, lng: -105 }] },
        ]) {
            expect(dayInputSchema.safeParse(invalid).success).toBe(false);
        }
    });

    it("takes 1 to 21 different dates", () => {
        const days = (count: number) => ({
            days: Array.from({ length: count }, (_, i) => ({
                ...day,
                date: `2027-01-${String(i + 1).padStart(2, "0")}`,
            })),
        });
        expect(MAX_PLAY_DAYS).toBe(21);
        for (const count of [1, 21]) {
            expect(planInputSchema.parse(days(count))).toEqual(days(count));
        }
        for (const invalid of [
            days(0),
            days(22),
            { days: [day, { ...day, startMinute: 0 }] },
            { ...days(1), template: small() },
        ]) {
            expect(planInputSchema.safeParse(invalid).success).toBe(false);
        }
    });

    it("checks the shared suggestion settings", () => {
        const input = (suggestion: unknown) => ({
            days: [{ ...day, stopIds: [UNION] }],
            suggestion,
        });
        for (const valid of [
            anyRoute,
            { limit: 500, chosenRoutesOnly: true, start: "fixed" },
        ]) {
            expect(planInputSchema.parse(input(valid))).toEqual(input(valid));
        }
        for (const change of [
            { limit: 0 },
            { limit: 501 },
            { limit: 99.5 },
            { start: "union" },
            { chosenRoutesOnly: undefined },
            { departureMinutes: 600 },
        ]) {
            expect(
                planInputSchema.safeParse(input({ ...anyRoute, ...change }))
                    .success,
            ).toBe(false);
        }
    });

    it("names a saved day by plan version and date", () => {
        const ref = { ...day, key: `1-${SAT}`, count: 31 };
        expect(dayRefSchema.parse(ref)).toEqual(ref);
        for (const change of [
            { key: SAT },
            { key: `01-${SAT}` },
            { key: `1-${SAT}\n` },
            { count: 0 },
            { stopIds: [UNION] },
        ]) {
            expect(dayRefSchema.safeParse({ ...ref, ...change }).success).toBe(
                false,
            );
        }
    });
});

describe("a board for each day", () => {
    it("resolves a manual day the way a single-day game does", () => {
        const template = small({ excludedStopIds: [UNION] });
        for (const date of [SAT, SUN, MON]) {
            expect(dayBoard(catalog, template, { date, ...hours })).toEqual(
                manualBoard(template, date),
            );
        }
    });

    it("keeps the host's lines through a day without service", () => {
        const template = small({
            routeIds: [...small().routeIds, STARTS_ON_SUNDAY],
        });
        const lines = (date: string) =>
            dayBoard(catalog, template, { date, ...hours }).setup.routeIds;
        expect(lines(SUN)).toContain(STARTS_ON_SUNDAY);
        expect(lines(SUN)).not.toContain(ENDS_AFTER_SATURDAY);
        expect(lines(SAT)).toContain(ENDS_AFTER_SATURDAY);
        expect(lines(SAT)).not.toContain(STARTS_ON_SUNDAY);
    });

    it("holds exactly the picked stops with the feed's own details", () => {
        const template = everyRoute({ startStopId: UNION });
        const base = manualBoard(template, MON);
        const picked = base.stops.filter((_, i) => i % 40 === 0);
        const stopIds = picked.map((stop) => stop.id).reverse();
        const board = dayBoard(
            catalog,
            template,
            { date: MON, ...hours, stopIds },
            { ...anyRoute, start: "fixed" },
        );
        expect(picked.length).toBeGreaterThan(50);
        expect(board.stops).toEqual(picked);
        expect(board.startStop).toEqual(base.startStop);
        expect(parseBoard(JSON.parse(JSON.stringify(board)))).toEqual(board);
        expect(createBoard(catalog, board.setup)).toEqual({ ok: true, board });
    });

    it.each<[string, Setup, string, string[], SuggestionSettings]>([
        ["a stop RTD does not have", everyRoute(), SAT, ["nope"], anyRoute],
        [
            "a stop without service that day",
            everyRoute(),
            SUN,
            [SATURDAY_ONLY_STOP],
            anyRoute,
        ],
        [
            "a stop outside the border",
            everyRoute(),
            SAT,
            [
                ids(
                    manualBoard(starterSetup(catalog, "medium", SAT), SAT),
                ).find(
                    (id) => !ids(manualBoard(everyRoute(), SAT)).includes(id),
                )!,
            ],
            anyRoute,
        ],
        [
            "a stop the host excluded",
            everyRoute({ excludedStopIds: [UNION] }),
            SAT,
            [UNION],
            anyRoute,
        ],
        [
            "a stop off the chosen lines",
            small(),
            SAT,
            [SATURDAY_ONLY_STOP],
            { ...anyRoute, chosenRoutesOnly: true },
        ],
    ])("refuses a pick that is %s", (_, template, date, bad, suggestion) => {
        const good = ids(manualBoard(template, date)).slice(0, 5);
        const day = { date, ...hours };
        expect(
            dayIssues(
                catalog,
                template,
                { ...day, stopIds: [...good, ...bad] },
                suggestion,
            ),
        ).toEqual(["unknownStop stopIds"]);
        expect(
            dayIssues(catalog, template, { ...day, stopIds: good }, suggestion),
        ).toEqual([]);
    });

    it("refuses picks that do not match how the game chooses stops", () => {
        const day = { date: SAT, ...hours };
        const picks = { ...day, stopIds: [UNION] };
        const fixed: SuggestionSettings = { ...anyRoute, start: "fixed" };
        const template = everyRoute();
        expect(dayIssues(catalog, template, picks)).toEqual([
            "invalidSetup stopIds",
        ]);
        expect(dayIssues(catalog, template, day, anyRoute)).toEqual([
            "invalidSetup stopIds",
        ]);
        expect(
            dayIssues(catalog, template, { ...day, stopIds: [] }, anyRoute),
        ).toEqual(["emptyGame stops"]);
        expect(dayIssues(catalog, template, picks, fixed)).toEqual([
            "invalidSetup startStopId",
        ]);
        expect(
            dayIssues(
                catalog,
                { ...template, startStopId: UNION },
                picks,
                fixed,
            ),
        ).toEqual([]);
    });

    it("refuses a day when the meeting stop has no service", () => {
        const template = small({ startStopId: SATURDAY_ONLY_STOP });
        expect(dayIssues(catalog, template, { date: SAT, ...hours })).toEqual(
            [],
        );
        expect(dayIssues(catalog, template, { date: SUN, ...hours })).toEqual([
            "unknownStop startStopId",
        ]);
    });

    it("refuses a day without service or outside the schedule", () => {
        const template = small({ routeIds: [ENDS_AFTER_SATURDAY] });
        expect(dayIssues(catalog, template, { date: MON, ...hours })).toEqual([
            "emptyGame stops",
        ]);
        expect(
            dayIssues(catalog, template, { date: "2027-06-01", ...hours }),
        ).toEqual(["dateOutsideFeed date"]);
    });

    describe("after RTD publishes a newer schedule", () => {
        const renamed = (rows: unknown[][], from: string, to: string) =>
            rows.map((row) => (row[0] === from ? [to, ...row.slice(1)] : row));
        const next = parseCatalog({
            ...raw,
            feedVersion: "next-feed",
            routes: renamed(raw.routes, "A", "A_2"),
            stops: renamed(raw.stops, SATURDAY_ONLY_STOP, "11103_2"),
        });
        const day = { date: SAT, ...hours };

        it("prepares a changed day from the new schedule", () => {
            const template = small({ excludedStopIds: [SATURDAY_ONLY_STOP] });
            const board = dayBoard(next, template, day);
            expect(board.feedVersion).toBe("next-feed");
            expect(board.setup).toEqual({
                ...template,
                feedVersion: "next-feed",
                routeIds: template.routeIds.filter((id) => id !== "A"),
                excludedStopIds: [],
            });
        });

        it("lets a game that takes any line use the new lines", () => {
            const onlyNew = createBoard(next, {
                ...small({ routeIds: ["A_2"] }),
                feedVersion: "next-feed",
            });
            if (!onlyNew.ok) throw new Error("the new line needs stops");
            const stopIds = ids(onlyNew.board);
            const lonely = stopIds.filter(
                (id) =>
                    next.stops.find((stop) => stop.id === id)!.links.length ===
                    3,
            );
            expect(lonely.length).toBeGreaterThan(0);
            const board = dayBoard(
                next,
                everyRoute(),
                { ...day, stopIds: lonely },
                anyRoute,
            );
            expect(ids(board)).toEqual(lonely);
        });
    });
});

describe("creating a plan", () => {
    const picks = (template: Setup, date: string, count: number) =>
        ids(manualBoard(template, date)).slice(0, count);

    it("saves each day in date order with its own board", () => {
        const template = everyRoute({ excludedStopIds: [UNION] });
        const input: PlanInput = {
            days: [
                {
                    date: MON,
                    startMinute: 0,
                    endMinute: 1440,
                    stopIds: picks(template, MON, 40),
                },
                { date: SAT, ...hours, stopIds: picks(template, SAT, 35) },
            ],
            suggestion: anyRoute,
        };
        const { plan, boards } = planned(template, input);
        const [saturday, monday] = [
            { date: SAT, ...hours, key: `0-${SAT}`, count: 35 },
            {
                date: MON,
                startMinute: 0,
                endMinute: 1440,
                key: `0-${MON}`,
                count: 40,
            },
        ];
        expect(plan).toEqual({
            template,
            suggestion: anyRoute,
            days: [saturday, monday],
            version: 0,
            current: saturday,
        });
        expect([...boards.keys()].sort()).toEqual([saturday.key, monday.key]);
        for (const day of input.days) {
            const board = boards.get(`0-${day.date}`)!;
            expect(board.setup.date).toBe(day.date);
            expect(new Set(ids(board))).toEqual(new Set(day.stopIds));
        }
        expect(gamePlanSchema.parse(JSON.parse(JSON.stringify(plan)))).toEqual(
            plan,
        );
    });

    it("keeps the host's setup as sent, whatever runs that day", () => {
        const template = small({
            date: SUN,
            routeIds: [...small().routeIds, "483"],
        });
        const { plan, boards } = planned(template, {
            days: [
                { date: SUN, ...hours },
                { date: MON, ...hours },
            ],
        });
        expect(plan.template).toEqual(template);
        expect(plan).not.toHaveProperty("suggestion");
        const lines = (key: string) => boards.get(key)!.setup.routeIds;
        expect(lines(`0-${SUN}`)).not.toContain("483");
        expect(lines(`0-${MON}`)).toContain("483");
    });

    it("refuses an old schedule, unknown lines and a mismatched first day", () => {
        const days: DayInput[] = [
            { date: SAT, ...hours },
            { date: SUN, ...hours },
        ];
        expect(planIssues(small(), { days })).toEqual([]);
        expect(planIssues(small({ feedVersion: "old" }), { days })).toEqual([
            "staleFeed feedVersion",
        ]);
        expect(planIssues(small({ routeIds: ["nope"] }), { days })).toEqual([
            "unknownRoute routeIds",
        ]);
        expect(planIssues(small({ date: SUN }), { days })).toEqual([
            "invalidSetup date",
        ]);
    });

    it("names every day that cannot be played", () => {
        const template = small({ startStopId: SATURDAY_ONLY_STOP });
        expect(
            planIssues(template, {
                days: [SAT, SUN, MON].map((date) => ({ date, ...hours })),
            }),
        ).toEqual([
            "unknownStop days.1.startStopId",
            "unknownStop days.2.startStopId",
        ]);
    });

    it("rejects a damaged saved plan", () => {
        const { plan } = planned(small(), { days: [{ date: SAT, ...hours }] });
        const damaged: [string, unknown][] = [
            ["no days", { ...plan, days: [] }],
            [
                "a repeated date",
                { ...plan, days: [plan.days[0], plan.current] },
            ],
            ["no current day", { ...plan, current: undefined }],
            ["a negative version", { ...plan, version: -1 }],
            ["a board", { ...plan, board: manualBoard(small(), SAT) }],
        ];
        expect(gamePlanSchema.safeParse(plan).success).toBe(true);
        for (const [what, value] of damaged) {
            expect(gamePlanSchema.safeParse(value).success, what).toBe(false);
        }
    });
});
