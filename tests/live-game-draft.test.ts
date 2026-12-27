import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { createPlan, type SuggestionSettings } from "@/live/plan";
import type { DayDraft } from "@/live/setup/DayFields";
import { previewSetup } from "@/live/setup/draft";
import {
    type GameAction,
    gameDays,
    type GameDraft,
    gameProblems,
    openForm,
    reduceGame,
    sharedTemplate,
    staleReasons,
    startGame,
    trialDay,
} from "@/live/setup/game-draft";
import { suggestForm } from "@/live/setup/suggest-request";
import { parseCatalog, serviceDay } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const SATURDAY = "2027-01-02";
const SUNDAY = "2027-01-03";
const MONDAY = "2027-01-04";
const UNION = "33727";
const LAKEWOOD = "34237";

const on = (date: string, start = "10:00", end = "17:00"): DayDraft => ({
    date,
    start,
    end,
});
const then = (game: GameDraft, ...actions: GameAction[]) =>
    actions.reduce(
        (current, action) => reduceGame(catalog, current, action),
        game,
    );
const setUp = (...actions: GameAction[]) =>
    then(
        startGame(catalog),
        { type: "firstDay", day: on(SATURDAY) },
        ...actions,
    );
const problemsOf = (game: GameDraft) =>
    gameProblems(catalog, game).map(({ fieldId, text }) => [fieldId, text]);
const datesOf = (game: GameDraft) => gameDays(game).map(({ date }) => date);

const VARIED: SuggestionSettings = {
    limit: 300,
    start: "varied",
    chosenRoutesOnly: false,
};
const allRouteIds = catalog.routes.map(({ id }) => id);
const stopIds = serviceDay(catalog, SATURDAY)
    .stops.filter((stop) => stop.mode === "rail")
    .slice(0, 5)
    .map(({ id }) => id);
const useStops = (
    settings = VARIED,
    start = "10:00",
    startStopId?: string,
): GameAction => ({
    type: "useSuggestion",
    suggest: {
        type: "suggest",
        stopIds,
        routeIds: settings.chosenRoutesOnly ? [] : allRouteIds,
        ...(startStopId && { startStopId }),
    },
    settings,
    start,
});
const FIXED: SuggestionSettings = { ...VARIED, start: "fixed" };
const SPACED: SuggestionSettings = { ...VARIED, start: "spaced" };

describe("the name", () => {
    test("starts with one anyone may see", () => {
        for (const roll of [0, 0.5, 0.999]) {
            const game = startGame(catalog, () => roll);
            expect(game.name).toBeTruthy();
            expect(problemsOf(game).map(([id]) => id)).not.toContain(
                "setup-name",
            );
        }
    });

    test.each([
        ["   ", /Enter a name/],
        ["x".repeat(41), /40 characters or fewer/],
        ["play at example.com", /links and invite codes/],
    ])("refuses %j", (name, text) => {
        expect(problemsOf(setUp({ type: "name", name }))).toEqual([
            ["setup-name", expect.stringMatching(text)],
        ]);
    });
});

describe("the days", () => {
    test("each keeps its own date and hours", () => {
        const game = setUp(
            { type: "addDay" },
            { type: "addDay" },
            {
                type: "laterDay",
                key: 2,
                day: on("2027-02-06", "18:00", "00:00"),
            },
            { type: "firstDay", day: on(SATURDAY, "09:15", "12:00") },
        );
        expect(gameDays(game)).toEqual([
            on(SATURDAY, "09:15", "12:00"),
            on(SUNDAY),
            on("2027-02-06", "18:00", "00:00"),
        ]);
        expect(problemsOf(game)).toEqual([]);
        expect(gameDays(then(game, { type: "removeDay", key: 1 }))).toEqual([
            on(SATURDAY, "09:15", "12:00"),
            on("2027-02-06", "18:00", "00:00"),
        ]);
    });

    test("a first day moved past a later one leaves it to the host", () => {
        const game = setUp(
            { type: "addDay" },
            { type: "firstDay", day: on(MONDAY) },
        );
        expect(datesOf(game)).toEqual([MONDAY, SUNDAY]);
        expect(problemsOf(game)).toEqual([
            ["setup-day-2", expect.stringContaining("after Jan 4, 2027")],
        ]);
    });

    test.each<[string, DayDraft, string, RegExp]>([
        ["the first day again", on(SATURDAY), "setup-day-2", /already a day/],
        ["another day again", on(MONDAY), "setup-day-3", /already a day/],
        [
            "a date after the schedule",
            on("2027-06-01"),
            "setup-day-2",
            /covers/,
        ],
        ["no date", on(""), "setup-day-2", /Choose the game date/],
        ["no start", on(SUNDAY, ""), "setup-day-2-start", /start time/],
        ["no end", on(SUNDAY, "10:00", ""), "setup-day-2-end", /end time/],
        [
            "an earlier end",
            on(SUNDAY, "10:00", "09:00"),
            "setup-day-2-end",
            /after/,
        ],
    ])("refuses %s", (_, day, fieldId, text) => {
        const game = setUp(
            { type: "addDay" },
            { type: "addDay" },
            { type: "laterDay", key: 1, day },
        );
        expect(problemsOf(game)).toEqual([
            [fieldId, expect.stringMatching(text)],
        ]);
    });

    test("puts later days in date order when asked", () => {
        const game = setUp(
            { type: "addDay" },
            { type: "addDay" },
            { type: "laterDay", key: 1, day: on("2027-01-09") },
        );
        expect(problemsOf(game)).toEqual([]);
        expect(datesOf(then(game, { type: "sortDays" }))).toEqual([
            SATURDAY,
            MONDAY,
            "2027-01-09",
        ]);
    });

    test("stops at 21 days, and leaves a day after the schedule blank", () => {
        const adds = Array.from({ length: 30 }, () => ({
            type: "addDay" as const,
        }));
        const full = setUp(...adds);
        expect(datesOf(full)).toHaveLength(21);
        expect(new Set(datesOf(full)).size).toBe(21);
        const last = setUp(
            { type: "firstDay", day: on(catalog.validTo) },
            { type: "addDay" },
        );
        expect(datesOf(last)).toEqual([catalog.validTo, ""]);
    });
});

describe("suggested stops", () => {
    test("share every line and only hand exclusions with later days", () => {
        const [kept, dropped] = stopIds;
        const game = setUp(
            { type: "stops", ids: [dropped], excluded: true },
            useStops(),
        );
        const template = sharedTemplate(catalog, game);
        expect(template.routeIds).toEqual(allRouteIds);
        expect(template.excludedStopIds).toEqual([dropped]);
        expect(
            previewSetup(catalog, game.setup).excludedStopIds.length,
        ).toBeGreaterThan(1);
        const plan = createPlan(catalog, template, {
            days: [
                {
                    date: SATURDAY,
                    startMinute: 600,
                    endMinute: 1020,
                    stopIds: [kept],
                },
            ],
            suggestion: VARIED,
        });
        expect(plan.ok).toBe(true);
    });

    test("keep the lines the host chose, even without service that day", () => {
        const [running] = serviceDay(catalog, SATURDAY).routes;
        const absent = catalog.routes.find(
            ({ id }) =>
                !serviceDay(catalog, SATURDAY).routes.some(
                    (route) => route.id === id,
                ),
        )!;
        const chosen = [running.id, absent.id];
        const game = setUp(
            { type: "noRoutes" },
            { type: "routes", ids: chosen, on: true },
            useStops({ ...VARIED, chosenRoutesOnly: true }),
        );
        const { routeIds } = sharedTemplate(catalog, game);
        expect(new Set(routeIds)).toEqual(new Set(chosen));
    });

    const hours: GameAction = {
        type: "firstDay",
        day: on(SATURDAY, "10:00", "18:00"),
    };
    test.each<[string, GameAction, GameAction, string[]]>([
        ["the hours", useStops(), hours, ["hours"]],
        [
            "the date",
            useStops(),
            { type: "firstDay", day: on(SUNDAY) },
            ["game date"],
        ],
        [
            "the hiding time",
            useStops(),
            { type: "hidingMinutes", value: "45" },
            ["hiding time"],
        ],
        [
            "the fixed start",
            useStops(FIXED, "10:00", UNION),
            { type: "start", id: LAKEWOOD },
            ["start"],
        ],
        [
            "a start that the search never used",
            useStops(),
            { type: "start", id: UNION },
            [],
        ],
        ["another day", useStops(), { type: "addDay" }, []],
        [
            "the date of a spaced list",
            useStops(SPACED),
            { type: "firstDay", day: on(SUNDAY) },
            ["game date"],
        ],
        [
            "the zone radius of a spaced list",
            useStops(SPACED),
            { type: "radiusMiles", value: "0.5" },
            ["zone radius"],
        ],
        [
            "the routes of a spaced list",
            useStops(SPACED),
            { type: "routes", ids: [allRouteIds[0]], on: false },
            ["routes"],
        ],
    ])("notice a change to %s", (_, use, change, reasons) => {
        const used = setUp(use);
        expect(staleReasons(used)).toEqual([]);
        expect(staleReasons(then(used, change))).toEqual(reasons);
    });

    test("a spaced list outlasts a new start, hiding time and hours", () => {
        const game = setUp(
            useStops(SPACED),
            { type: "start", id: UNION },
            { type: "hidingMinutes", value: "45" },
            { type: "firstDay", day: on(SATURDAY, "06:00", "23:00") },
        );
        expect(staleReasons(game)).toEqual([]);
        expect(game.setup.draft.suggested?.stopIds).toEqual(new Set(stopIds));
        const undone = then(game, { type: "undoSuggestion" });
        expect(undone.setup.draft.startStopId).toBe(UNION);
        expect(gameDays(undone)).toEqual([on(SATURDAY, "06:00", "23:00")]);
    });

    test("are current again once the hours go back", () => {
        const back: GameAction = { type: "firstDay", day: on(SATURDAY) };
        expect(staleReasons(setUp(useStops(), hours, back))).toEqual([]);
    });

    test("set the day's start to the time hiders leave, and undo it", () => {
        const used = setUp(useStops(FIXED, "13:30", UNION));
        expect(gameDays(used)).toEqual([on(SATURDAY, "13:30")]);
        expect(staleReasons(used)).toEqual([]);
        const again = then(used, useStops(FIXED, "15:00", UNION));
        expect(gameDays(then(again, { type: "undoSuggestion" }))).toEqual([
            on(SATURDAY),
        ]);

        const edited = then(used, {
            type: "firstDay",
            day: on(SATURDAY, "11:00"),
        });
        expect(gameDays(then(edited, { type: "undoSuggestion" }))).toEqual([
            on(SATURDAY, "11:00"),
        ]);
    });

    test("a size change drops them and its undo brings back their settings", () => {
        const used = setUp(useStops());
        const small = then(used, { type: "size", size: "small" });
        expect(staleReasons(small)).toEqual([]);
        expect(openForm(small)).toMatchObject({ limit: "100" });
        const undone = then(small, { type: "undoSize" });
        expect(openForm(undone)).toMatchObject({ limit: "300" });
    });

    test("a new trial opens with the settings and start in use", () => {
        const day: GameAction = {
            type: "firstDay",
            day: on(SATURDAY, "09:00"),
        };
        expect(openForm(setUp(day))).toEqual({
            ...suggestForm("medium"),
            time: "09:00",
        });
        const settings = { ...FIXED, chosenRoutesOnly: true };
        expect(
            openForm(setUp(day, useStops(settings, "13:30", UNION))),
        ).toMatchObject({
            limit: "300",
            chosenRoutesOnly: true,
            start: "fixed",
            startId: UNION,
            time: "13:30",
        });
    });

    test("a planned border keeps the star and route filter when spacing stops inside it", () => {
        const game = setUp();
        const use = useStops(
            { ...FIXED, limit: 150, chosenRoutesOnly: true },
            "10:00",
            UNION,
        );
        if (use.type !== "useSuggestion") throw new Error("expected stops");
        const planned = then(game, {
            ...use,
            suggest: { ...use.suggest, border: game.setup.draft.border },
        });
        expect(openForm(planned)).toMatchObject({
            mode: "inside",
            start: "spaced",
            limit: "500",
            chosenRoutesOnly: true,
            startId: UNION,
        });
        expect(openForm(planned, "fromStart")).toMatchObject({
            start: "fixed",
            startId: UNION,
            limit: "150",
        });
    });

    test("a new trial never changes the method because of the star", () => {
        const star: GameAction = { type: "start", id: UNION };
        expect(openForm(setUp(star))).toMatchObject({
            start: "spaced",
            startId: UNION,
            limit: "500",
        });
        for (const settings of [SPACED, VARIED])
            expect(openForm(setUp(useStops(settings), star))).toMatchObject({
                start: settings.start,
                limit: "300",
            });
        const cleared = setUp(useStops(FIXED, "10:00", UNION), {
            type: "start",
            id: null,
        });
        expect(openForm(cleared)).toMatchObject({
            start: "fixed",
            startId: null,
        });
    });

    test("a trial's leaving time only moves a fixed start", () => {
        const day = { date: SATURDAY, startMinute: 600, endMinute: 1020 };
        const form = { ...suggestForm("medium"), time: "13:30" };
        expect(trialDay(day, form)).toEqual(day);
        expect(trialDay(day, { ...form, start: "varied" })).toEqual(day);
        const fixed = { ...form, start: "fixed" as const };
        expect(trialDay(day, fixed)).toEqual({ ...day, startMinute: 810 });
        expect(trialDay(day, { ...fixed, time: "" })).toBeNull();
    });
});

test("an edit after the review needs a new one, a new name does not", () => {
    const game = setUp({ type: "addDay" });
    const approval = {
        template: sharedTemplate(catalog, game),
        days: [
            { date: SATURDAY, startMinute: 600, endMinute: 1020 },
            { date: SUNDAY, startMinute: 600, endMinute: 1020 },
        ],
    };
    const approved = then(game, { type: "approve", approval });
    expect(
        then(approved, { type: "name", name: "Sunday Sprint" }).approval,
    ).toEqual(approval);
    const edits: GameAction[] = [
        { type: "laterDay", key: 1, day: on(SUNDAY, "11:00") },
        { type: "radiusMiles", value: "0.5" },
        { type: "stops", ids: [stopIds[0]], excluded: true },
        useStops(),
    ];
    for (const edit of edits) expect(then(approved, edit).approval).toBeNull();
});
