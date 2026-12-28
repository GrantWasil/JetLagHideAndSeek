import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { actionSchema, createRequestSchema, snapshotSchema } from "@/live/api";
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
    type DayRef,
    dayRefSchema,
    type GamePlan,
    gamePlanSchema,
    isDayCurrent,
    MAX_PLAY_DAYS,
    type PlanInput,
    planInputSchema,
    playDaySchema,
    type SuggestionSettings,
} from "@/live/plan";
import {
    type Command,
    commandSchema,
    MAX_COMMAND_BYTES,
    type TeamId,
    teamViewSchema,
} from "@/live/protocol";
import {
    checkDuplicate,
    createGame,
    decide,
    type Decision,
    type GameState,
    gameStateSchema,
    projectView,
    visibleRevision,
} from "@/live/round";
import type { CommandBody } from "@/live/screen";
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
            { limit: 500, chosenRoutesOnly: false, start: "spaced" },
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
        const spaced: SuggestionSettings = { ...anyRoute, start: "spaced" };
        expect(dayIssues(catalog, template, picks, spaced)).toEqual([]);
        expect(dayIssues(catalog, template, day, spaced)).toEqual([
            "invalidSetup stopIds",
        ]);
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

    const renamed = (rows: unknown[][], from: string, to: string) =>
        rows.map((row) => (row[0] === from ? [to, ...row.slice(1)] : row));

    describe("after RTD publishes a newer schedule", () => {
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

    describe("after RTD replaces ids without a new schedule version", () => {
        const W = "103W";
        const NEW_W = "103W_2";
        const revised = parseCatalog({
            ...raw,
            routes: renamed(raw.routes, W, NEW_W),
            stops: renamed(raw.stops, SATURDAY_ONLY_STOP, "11103_2"),
        });
        const day = { date: SAT, ...hours };
        const chosenOnly = { ...anyRoute, chosenRoutesOnly: true };
        const survivors = small().routeIds.filter((id) => id !== W);
        const stopsOn = (routeIds: string[]) => {
            const result = createBoard(revised, small({ routeIds }));
            if (!result.ok) throw new Error(JSON.stringify(result.issues));
            return ids(result.board);
        };
        const onlyNewW = stopsOn([NEW_W]).filter(
            (id) => !stopsOn(survivors).includes(id),
        );

        it("rebuilds a manual day from the lines and exclusions left", () => {
            const template = small({
                excludedStopIds: [SATURDAY_ONLY_STOP, UNION],
            });
            const board = dayBoard(revised, template, day);
            expect(board.setup).toEqual({
                ...template,
                routeIds: survivors,
                excludedStopIds: [UNION],
            });
            expect(ids(board)).toEqual(
                stopsOn(survivors).filter((id) => id !== UNION),
            );
            expect(onlyNewW.length).toBeGreaterThan(0);
        });

        it("keeps suggested picks on the chosen lines left", () => {
            const good = stopsOn(survivors).slice(0, 5);
            const pick = (stopIds: string[]) =>
                dayIssues(revised, small(), { ...day, stopIds }, chosenOnly);
            expect(pick(good)).toEqual([]);
            expect(pick([...good, onlyNewW[0]])).toEqual([
                "unknownStop stopIds",
            ]);
        });

        it("lets a game that takes any line use the replacement", () => {
            const board = dayBoard(
                revised,
                everyRoute(),
                { ...day, stopIds: onlyNewW },
                anyRoute,
            );
            expect(ids(board)).toEqual(onlyNewW);
        });

        it("adds no lines when only an exclusion is gone", () => {
            const template = small({
                routeIds: survivors,
                excludedStopIds: [SATURDAY_ONLY_STOP],
            });
            const pick = (stopIds: string[]) =>
                dayIssues(revised, template, { ...day, stopIds }, anyRoute);
            expect(pick(stopsOn(survivors).slice(0, 5))).toEqual([]);
            expect(pick(onlyNewW)).toEqual(
                onlyNewW.map(() => "unknownStop stopIds"),
            );
        });

        it("uses the one chosen line left, and refuses a day with none", () => {
            const oneLeft = small({ routeIds: ["A", W] });
            const noneLeft = small({ routeIds: [W] });
            const picks = { ...day, stopIds: [UNION] };
            expect(ids(dayBoard(revised, oneLeft, day))).toEqual(
                stopsOn(["A"]),
            );
            expect(dayIssues(revised, oneLeft, picks, chosenOnly)).toEqual([]);
            expect(dayIssues(revised, noneLeft, day)).toEqual([
                "emptyGame stops",
            ]);
            expect(dayIssues(revised, noneLeft, picks, chosenOnly)).toEqual([
                "emptyGame stops",
            ]);
        });

        it("refuses a meeting stop that is gone", () => {
            const template = small({ startStopId: SATURDAY_ONLY_STOP });
            expect(dayIssues(revised, template, day)).toEqual([
                "unknownStop startStopId",
            ]);
        });

        it("starts a round only after the changed day is saved again", () => {
            const { plan, boards } = planned(small(), { days: [day] });
            const before = boards.get(plan.current.key)!;
            expect(isDayCurrent(revised, plan, before)).toBe(false);
            const repaired = dayBoard(revised, plan.template, day);
            expect(isDayCurrent(revised, plan, repaired)).toBe(true);
        });

        it("still refuses a new game that names missing ids", () => {
            const template = small({ excludedStopIds: [SATURDAY_ONLY_STOP] });
            const result = createPlan(revised, template, { days: [day] });
            expect(result).toMatchObject({
                ok: false,
                issues: [
                    { code: "unknownRoute", path: "routeIds" },
                    { code: "unknownStop", path: "excludedStopIds" },
                ],
            });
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

describe("checking a saved day before a round", () => {
    const LAKEWOOD = "34237";
    type Row = [id: string, ...rest: unknown[]];
    const republish = (change: object) => parseCatalog({ ...raw, ...change });
    const edit = (rows: Row[], id: string, change: (row: Row) => Row) =>
        rows.map((row) => (row[0] === id ? change(row) : row));
    const without = (id: string) =>
        republish({ stops: raw.stops.filter((row: Row) => row[0] !== id) });

    function saved(template: Setup, stopIds?: string[]) {
        const day = { date: SUN, ...hours, ...(stopIds && { stopIds }) };
        const { plan, boards } = planned(
            { ...template, date: SUN },
            { days: [day], ...(stopIds && { suggestion: anyRoute }) },
        );
        const board = parseBoard(
            JSON.parse(JSON.stringify(boards.get(plan.current.key))),
        );
        return { plan, board };
    }

    const everyStop = ids(manualBoard(small(), SUN));
    const others = everyStop.filter((id) => id !== LAKEWOOD);

    it("accepts a day the schedule still matches", () => {
        for (const { plan, board } of [
            saved(small({ startStopId: UNION })),
            saved(small(), others),
        ]) {
            expect(isDayCurrent(catalog, plan, board)).toBe(true);
        }
    });

    it("refuses a newer schedule even if nothing else changed", () => {
        const { plan, board } = saved(small());
        const newer = republish({ feedVersion: "next-feed" });
        expect(isDayCurrent(newer, plan, board)).toBe(false);
        const reviewed = dayBoard(newer, plan.template, { date: SUN });
        expect(isDayCurrent(newer, plan, reviewed)).toBe(true);
        expect(isDayCurrent(catalog, plan, reviewed)).toBe(false);
    });

    it("refuses a day that lost an approved stop", () => {
        for (const { plan, board } of [
            saved(small()),
            saved(small(), everyStop),
        ]) {
            expect(isDayCurrent(without(LAKEWOOD), plan, board)).toBe(false);
        }
    });

    it("compares suggested days by their approved stops only", () => {
        const { plan, board } = saved(small(), others);
        expect(isDayCurrent(without(LAKEWOOD), plan, board)).toBe(true);
    });

    it("refuses a manual day that would gain a stop", () => {
        const { plan } = saved(small());
        const before = dayBoard(without(LAKEWOOD), plan.template, {
            date: SUN,
        });
        expect(isDayCurrent(catalog, plan, before)).toBe(false);
    });

    it.each<[string, object]>([
        [
            "a stop moved",
            {
                stops: edit(raw.stops, LAKEWOOD, ([id, name, lat, ...rest]) => [
                    id,
                    name,
                    (lat as number) + 0.001,
                    ...rest,
                ]),
            },
        ],
        [
            "a line changed its name",
            {
                routes: edit(raw.routes, "A", ([id, code, , ...rest]) => [
                    id,
                    code,
                    "Renamed line",
                    ...rest,
                ]),
            },
        ],
        [
            "the start lost its service",
            { stops: raw.stops.filter((row: Row) => row[0] !== UNION) },
        ],
        ["the date left the schedule", { validTo: SAT }],
    ])("refuses a day after %s", (_, change) => {
        const { plan, board } = saved(
            small({ startStopId: UNION }),
            everyStop.filter((id) => id !== UNION),
        );
        expect(isDayCurrent(republish(change), plan, board)).toBe(false);
    });
});

describe("requests and commands", () => {
    const envelope = {
        id: "6f1c2a52-6d0e-4b5c-9a39-0f6a4f3b2a11",
        expectedRevision: 3,
    };
    const day = { date: SAT, ...hours };
    const saveDay = {
        ...envelope,
        type: "save-day",
        day,
        expectedPlanVersion: 0,
        feedVersion: catalog.feedVersion,
    };
    const request = {
        gameId: GAME_ID,
        tokens: { a: "A".repeat(43), b: `${"B".repeat(42)}A` },
        setup: small(),
    };

    it("reads a single-day create request byte for byte as before", () => {
        const sent = JSON.stringify(request);
        expect(
            JSON.stringify(createRequestSchema.parse(JSON.parse(sent))),
        ).toBe(sent);
    });

    it("takes a public name and a plan, together or alone", () => {
        const plan = { days: [day] };
        const publicName = "Saturday test";
        for (const extra of [{ publicName, plan }, { publicName }, { plan }]) {
            const sent = { ...request, ...extra };
            expect(createRequestSchema.parse(sent)).toEqual(sent);
        }
        for (const extra of [
            { publicName: "evil.com" },
            { publicName: "" },
            { plan: { days: [] } },
            { plan: { ...plan, version: 4 } },
        ]) {
            expect(
                createRequestSchema.safeParse({ ...request, ...extra }).success,
            ).toBe(false);
        }
    });

    it("takes the dated commands through the action envelope", () => {
        for (const command of [
            { ...envelope, type: "start" },
            {
                ...envelope,
                type: "start",
                dayKey: `1-${SAT}`,
                expectedPlanVersion: 1,
            },
            saveDay,
            { ...saveDay, by: "Sam", replaces: SUN },
            { ...saveDay, day: { ...day, stopIds: [UNION] } },
            {
                ...envelope,
                type: "remove-day",
                date: SAT,
                expectedPlanVersion: 2,
            },
        ]) {
            expect(actionSchema.parse({ command })).toEqual({ command });
        }
    });

    it.each<[string, object]>([
        ["a day without a plan version", { expectedPlanVersion: undefined }],
        ["a day without a feed version", { feedVersion: undefined }],
        ["a day with a board", { board: { stops: [] } }],
        ["a day with a stop count", { day: { ...day, count: 5 } }],
        ["a day that ends early", { day: { ...day, endMinute: 1 } }],
        ["a day replacing no real date", { replaces: "2027-02-30" }],
        ["a start with a bare date", { type: "start", dayKey: SAT }],
        ["a removal without a date", { type: "remove-day" }],
    ])("refuses %s", (_, change) => {
        expect(commandSchema.safeParse(saveDay).success).toBe(true);
        expect(commandSchema.safeParse({ ...saveDay, ...change }).success).toBe(
            false,
        );
    });

    it("fits 900 picks in one command", () => {
        const longest = [...catalog.stopIds]
            .sort((a, b) => b.length - a.length)
            .slice(0, 900);
        const command = commandSchema.parse({
            ...saveDay,
            expectedRevision: Number.MAX_SAFE_INTEGER,
            expectedPlanVersion: Number.MAX_SAFE_INTEGER,
            by: "🏔".repeat(12),
            replaces: SUN,
            day: { ...day, stopIds: longest },
        });
        const bytes = new TextEncoder().encode(JSON.stringify(command));
        expect(bytes.byteLength).toBeLessThanOrEqual(MAX_COMMAND_BYTES);
    });
});

describe("a dated game", () => {
    const START = Date.UTC(2027, 0, 2, 17, 0, 0);
    const MINUTE = 60_000;
    const DEADLINE = START + 30 * MINUTE;
    const NAME = "Saturday test";
    const evening = { startMinute: 18 * 60, endMinute: 1440 };
    const radius: CommandBody = {
        type: "ask",
        question: {
            kind: "radius",
            center: { lat: 39.7539, lng: -105.0002 },
            miles: 1,
        },
    };

    let sent = 0;

    function command(
        state: GameState,
        team: TeamId,
        body: CommandBody,
    ): Command {
        return commandSchema.parse({
            ...body,
            id: `00000000-0000-4000-8000-${String(++sent).padStart(12, "0")}`,
            expectedRevision: visibleRevision(state, team),
        });
    }

    function submit(
        state: GameState,
        team: TeamId,
        command: Command,
        now = START,
        dayBoard: Board | null | undefined = undefined,
    ): Decision {
        const { plan } = state;
        const prepared =
            plan && command.type === "save-day" && dayBoard === undefined
                ? createDayBoard(
                      catalog,
                      plan.template,
                      command.day,
                      plan.suggestion,
                  )
                : null;
        return decide({
            rules: {
                hidingMinutes: 30,
                eligibleStopIds: new Set([UNION]),
                dayBoard:
                    dayBoard ?? (prepared?.ok ? prepared.board : undefined),
            },
            state,
            team,
            command,
            now,
        });
    }

    function run(
        state: GameState,
        team: TeamId,
        body: CommandBody,
        now = START,
    ): GameState {
        const decision = submit(state, team, command(state, team, body), now);
        if (!decision.ok) throw new Error(`Rejected: ${decision.reason}`);
        return decision.state;
    }

    function reason(
        state: GameState,
        team: TeamId,
        body: CommandBody,
        dayBoard?: Board | null,
    ) {
        const decision = submit(
            state,
            team,
            command(state, team, body),
            START,
            dayBoard,
        );
        return decision.ok ? "accepted" : decision.reason;
    }

    const planOf = (state: GameState): GamePlan => {
        if (!state.plan) throw new Error("expected a plan");
        return state.plan;
    };
    const dayOn = (state: GameState, date: string): DayRef => {
        const day = planOf(state).days.find((day) => day.date === date);
        if (!day) throw new Error(`${date} is not planned`);
        return day;
    };
    const start = (state: GameState, date: string): CommandBody => ({
        type: "start",
        dayKey: dayOn(state, date).key,
        expectedPlanVersion: planOf(state).version,
    });
    const save = (
        state: GameState,
        day: DayInput,
        replaces?: string,
    ): CommandBody => ({
        type: "save-day",
        day,
        ...(replaces && { replaces }),
        expectedPlanVersion: planOf(state).version,
        feedVersion: catalog.feedVersion,
    });
    const remove = (state: GameState, date: string): CommandBody => ({
        type: "remove-day",
        date,
        expectedPlanVersion: planOf(state).version,
    });
    const lock: CommandBody = { type: "lock", stationId: UNION };

    const lobby = (dates = [SAT, SUN]): GameState => ({
        ...createGame(),
        plan: planned(small({ date: dates[0] }), {
            days: dates.map((date) => ({ date, ...hours })),
        }).plan,
        publicName: NAME,
    });
    const playing = (date = SAT) => {
        const game = lobby();
        return run(game, "a", start(game, date));
    };
    const finished = () => {
        const locked = run(playing(), "a", lock, START + MINUTE);
        return run(locked, "b", { type: "finish" }, DEADLINE);
    };

    describe("starting a round", () => {
        it("starts on any planned day, whatever the server's date is", () => {
            const game = lobby();
            const sunday = dayOn(game, SUN);
            const longBefore = Date.UTC(2026, 11, 1);
            const after = run(game, "a", start(game, SUN), longBefore);
            expect(after.round).toMatchObject({
                stage: "active",
                startedAt: longBefore,
            });
            expect(after.plan).toEqual({ ...game.plan, current: sunday });
            expect(after.publicName).toBe(NAME);
            expect(after.revision).toBe(game.revision + 1);
        });

        it("needs the reviewed day and plan version", () => {
            const game = lobby();
            const ready = start(game, SAT);
            expect(reason(game, "a", ready)).toBe("accepted");
            expect(reason(game, "a", { type: "start" })).toBe("stale-plan");
            for (const change of [
                { dayKey: undefined },
                { expectedPlanVersion: undefined },
                { expectedPlanVersion: 1 },
                { dayKey: `0-${MON}` },
                { dayKey: `1-${SAT}` },
            ]) {
                expect(
                    reason(game, "a", { ...ready, ...change } as CommandBody),
                ).toBe("stale-plan");
            }
            expect(reason(game, "b", ready)).toBe("wrong-role");
            expect(reason(playing(), "a", ready)).toBe("wrong-phase");
        });

        it("refuses a day whose hours changed after the review", () => {
            const game = lobby();
            const reviewed = start(game, SAT);
            const edited = run(
                game,
                "b",
                save(game, { date: SAT, ...evening }, SAT),
            );
            expect(reason(edited, "a", reviewed)).toBe("stale-plan");
            expect(
                reason(edited, "a", {
                    ...reviewed,
                    expectedPlanVersion: 1,
                } as CommandBody),
            ).toBe("stale-plan");
            expect(reason(edited, "a", start(edited, SAT))).toBe("accepted");
        });
    });

    describe("editing days", () => {
        it("adds a day with a key and count from the prepared board", () => {
            const game = lobby([SUN]);
            const after = run(game, "b", save(game, { date: SAT, ...evening }));
            const saturday = {
                date: SAT,
                ...evening,
                key: `1-${SAT}`,
                count: manualBoard(small(), SAT).stops.length,
            };
            expect(after.plan).toEqual({
                ...game.plan,
                days: [saturday, dayOn(game, SUN)],
                version: 1,
                current: saturday,
            });
            expect(gameStateSchema.parse(after)).toEqual(after);
        });

        it("gives a day a new key even when only its hours change", () => {
            const game = lobby();
            const once = run(
                game,
                "a",
                save(game, { date: SAT, ...evening }, SAT),
            );
            const twice = run(
                once,
                "b",
                save(once, { date: SAT, ...hours }, SAT),
            );
            expect(
                [game, once, twice].map((state) => dayOn(state, SAT).key),
            ).toEqual([`0-${SAT}`, `1-${SAT}`, `2-${SAT}`]);
            expect(dayOn(twice, SUN)).toEqual(dayOn(game, SUN));
        });

        it("moves a day to another date", () => {
            const game = lobby();
            const moved = run(
                game,
                "a",
                save(game, { date: MON, ...hours }, SAT),
            );
            expect(planOf(moved).days.map((day) => day.key)).toEqual([
                `0-${SUN}`,
                `1-${MON}`,
            ]);
            expect(planOf(moved).current).toEqual(dayOn(game, SUN));
        });

        it("removes a day but never the last one", () => {
            const game = lobby();
            const after = run(game, "b", remove(game, SAT));
            expect(planOf(after)).toMatchObject({
                days: [dayOn(game, SUN)],
                current: dayOn(game, SUN),
                version: 1,
            });
            expect(reason(after, "b", remove(after, SUN))).toBe("last-day");
            expect(reason(after, "b", remove(after, SAT))).toBe("unknown-day");
        });

        it("counts exactly the reviewed picks", () => {
            const template = everyRoute();
            const stopIds = ids(manualBoard(template, SAT)).slice(0, 40);
            const { plan } = planned(template, {
                days: [{ date: SAT, ...hours, stopIds }],
                suggestion: anyRoute,
            });
            const game = { ...createGame(), plan };
            const fewer = stopIds.slice(0, 33);
            const day = { date: SAT, ...hours, stopIds: fewer };
            const edit = save(game, day, SAT);
            expect(dayOn(run(game, "b", edit), SAT).count).toBe(33);
            const other = dayBoard(
                catalog,
                template,
                { ...day, stopIds: stopIds.slice(1, 34) },
                anyRoute,
            );
            expect(reason(game, "b", edit, other)).toBe("unchecked-day");
            expect(reason(game, "b", edit, manualBoard(template, SAT))).toBe(
                "unchecked-day",
            );
            expect(
                reason(
                    game,
                    "b",
                    save(game, { date: SAT, ...hours }, SAT),
                    manualBoard(template, SAT),
                ),
            ).toBe("unchecked-day");
        });

        it("refuses a day the server did not prepare", () => {
            const game = lobby();
            const edit = save(game, { date: MON, ...hours });
            expect(reason(game, "a", edit)).toBe("accepted");
            expect(reason(game, "a", edit, null)).toBe("unchecked-day");
            expect(reason(game, "a", edit, manualBoard(small(), SUN))).toBe(
                "unchecked-day",
            );
        });

        it("refuses a day reviewed on another schedule", () => {
            const game = lobby();
            const edit = save(game, { date: MON, ...hours });
            expect(
                reason(game, "a", {
                    ...edit,
                    feedVersion: "old-feed",
                } as CommandBody),
            ).toBe("stale-schedule");
            const board = manualBoard(small(), MON);
            const next = {
                ...board,
                feedVersion: "next-feed",
                setup: { ...board.setup, feedVersion: "next-feed" },
            };
            expect(reason(game, "a", edit, next)).toBe("stale-schedule");
            expect(
                reason(
                    game,
                    "a",
                    { ...edit, feedVersion: "next-feed" } as CommandBody,
                    next,
                ),
            ).toBe("accepted");
        });

        it("refuses a date that is taken, missing or one too many", () => {
            const game = lobby();
            expect(
                reason(game, "a", save(game, { date: SUN, ...evening })),
            ).toBe("date-taken");
            expect(
                reason(game, "a", save(game, { date: SUN, ...evening }, SAT)),
            ).toBe("date-taken");
            expect(
                reason(game, "a", save(game, { date: MON, ...hours }, MON)),
            ).toBe("unknown-day");

            const dates = Array.from({ length: MAX_PLAY_DAYS }, (_, i) =>
                new Date(Date.UTC(2027, 0, 2 + i)).toISOString().slice(0, 10),
            );
            const full = lobby(dates);
            const extra = { date: "2027-01-23", ...hours };
            expect(reason(full, "a", save(full, extra))).toBe("plan-full");
            expect(reason(full, "a", save(full, extra, SAT))).toBe("accepted");
        });

        it("lets one of two simultaneous edits win", () => {
            const game = lobby();
            const mine = command(game, "a", remove(game, SAT));
            const theirs = command(
                game,
                "b",
                save(game, { date: MON, ...hours }),
            );
            const first = submit(game, "a", mine);
            if (!first.ok) throw new Error(first.reason);
            expect(submit(first.state, "b", theirs)).toEqual({
                ok: false,
                reason: "stale-plan",
            });
        });

        it("still checks the revision the player reviewed", () => {
            const game = lobby();
            const edit = command(game, "a", remove(game, SUN));
            const started = run(game, "a", start(game, SAT));
            expect(submit(started, "a", edit)).toEqual({
                ok: false,
                reason: "stale-revision",
            });
        });

        it("keeps a retried edit recognisable without a new revision", () => {
            const game = playing();
            const edit = command(
                game,
                "b",
                save(game, { date: MON, ...hours }),
            );
            const decision = submit(game, "b", edit);
            if (!decision.ok) throw new Error(decision.reason);
            const { receipt, state } = decision;
            expect(state.revision).toBe(game.revision);
            expect(state.publicRevision).toBe(game.publicRevision);
            expect(receipt.revision).toBe(game.revision);
            const retry = commandSchema.parse(JSON.parse(JSON.stringify(edit)));
            expect(checkDuplicate(receipt, "b", retry)).toBe("duplicate");
            expect(
                checkDuplicate(receipt, "b", {
                    ...retry,
                    expectedPlanVersion: 9,
                } as Command),
            ).toBe("conflict");
        });
    });

    describe("during a round", () => {
        it("keeps the round and its day through every edit", () => {
            const game = run(playing(), "a", lock, START + MINUTE);
            const played = dayOn(game, SAT);
            const added = run(game, "b", save(game, { date: MON, ...hours }));
            const changed = run(
                added,
                "a",
                save(added, { date: SAT, ...evening }, SAT),
            );
            const removed = run(changed, "b", remove(changed, SAT));
            for (const state of [added, changed, removed]) {
                expect(state.round).toEqual(game.round);
                expect(planOf(state).current).toEqual(played);
                expect(planOf(state).template).toEqual(planOf(game).template);
            }
            expect(planOf(removed).days.map((day) => day.date)).toEqual([
                SUN,
                MON,
            ]);
        });

        it("does not void a lock or a question prepared before an edit", () => {
            const game = playing();
            const reviewedLock = command(game, "a", lock);
            const edited = run(game, "b", remove(game, SAT));
            const locked = submit(edited, "a", reviewedLock, START + MINUTE);
            if (!locked.ok) throw new Error(locked.reason);

            const question = command(locked.state, "b", radius);
            const again = run(
                locked.state,
                "a",
                save(locked.state, { date: MON, ...hours }),
            );
            expect(submit(again, "b", question, DEADLINE).ok).toBe(true);
        });

        it("shows seekers the same edit with and without an early lock", () => {
            const open = playing();
            const locked = run(open, "a", lock, START + MINUTE);
            const edits: ((state: GameState) => CommandBody)[] = [
                (state) => save(state, { date: MON, ...hours }),
                (state) => save(state, { date: SAT, ...evening }, SAT),
                (state) => remove(state, SAT),
                (state) => remove(state, "2027-01-20"),
            ];
            for (const team of ["a", "b"] as const) {
                const seen = [open, locked].map((game) => {
                    const views: string[] = [];
                    let state = game;
                    for (const edit of edits) {
                        const decision = submit(
                            state,
                            team,
                            command(state, team, edit(state)),
                            START + 2 * MINUTE,
                        );
                        if (decision.ok) state = decision.state;
                        views.push(
                            decision.ok ? "accepted" : decision.reason,
                            JSON.stringify(
                                projectView(state, "b", START + 2 * MINUTE),
                            ),
                        );
                    }
                    return views;
                });
                expect(seen[1]).toEqual(seen[0]);
                expect(seen[0]).toContain("unknown-day");
                expect(seen[0].join()).not.toContain(UNION);
            }
        });

        it("returns to the first planned day after a swap", () => {
            const game = finished();
            const edited = run(game, "b", remove(game, SAT), DEADLINE);
            expect(edited.round).toEqual(game.round);
            expect(planOf(edited).current).toEqual(dayOn(game, SAT));

            const swapped = run(edited, "a", { type: "swap" }, DEADLINE);
            expect(planOf(swapped).current).toEqual(dayOn(game, SUN));
            expect(swapped.publicName).toBe(NAME);
            expect(planOf(swapped).version).toBe(1);
            const next = run(swapped, "b", start(swapped, SUN), DEADLINE);
            expect(planOf(next).current).toEqual(dayOn(game, SUN));
        });
    });

    describe("on the wire", () => {
        it("shows both teams the name and plan in every phase", () => {
            for (const state of [lobby(), playing(SUN), finished()]) {
                for (const team of ["a", "b"] as const) {
                    const view = projectView(state, team, DEADLINE);
                    expect(view).toMatchObject({
                        publicName: NAME,
                        plan: state.plan,
                    });
                    const snapshot = {
                        view,
                        photoIds: [],
                        applicationServerKey: null,
                    };
                    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
                }
                expect(
                    gameStateSchema.parse(JSON.parse(JSON.stringify(state))),
                ).toEqual(state);
            }
        });

        it("leaves a single-day game exactly as it was", () => {
            const game = createGame();
            const started = run(game, "a", { type: "start" });
            expect(JSON.stringify(started)).toBe(
                JSON.stringify({
                    roundNumber: 1,
                    hidingTeam: "a",
                    history: [],
                    round: {
                        stage: "active",
                        startedAt: START,
                        deadline: DEADLINE,
                        exchanges: [],
                    },
                    revision: 1,
                    publicRevision: 1,
                }),
            );
            const view = projectView(started, "b", START);
            expect(Object.keys(view)).not.toContain("plan");
            expect(Object.keys(view)).not.toContain("publicName");
            expect(teamViewSchema.parse(view)).toEqual(view);
        });

        it("refuses dated commands in a single-day game", () => {
            const game = createGame();
            const named = { ...game, publicName: NAME };
            for (const state of [game, named]) {
                for (const body of [
                    start(lobby(), SAT),
                    { type: "start", dayKey: `0-${SAT}` },
                    { type: "start", expectedPlanVersion: 0 },
                    save(lobby(), { date: MON, ...hours }),
                    remove(lobby(), SAT),
                ] satisfies CommandBody[]) {
                    expect(reason(state, "a", body)).toBe("no-plan");
                }
            }
        });
    });
});
