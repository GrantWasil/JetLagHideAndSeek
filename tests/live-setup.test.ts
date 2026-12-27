import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
    createBoard,
    MEDIUM_BOUNDARY,
    previewBoard,
    type Ring,
    ringProblem,
    type Setup,
    SMALL_BOUNDARY,
    starterSetup,
} from "@/live/board";
import {
    borderFromRing,
    editorReducer,
    finishEdit,
    startEditor,
    traceBorder,
} from "@/live/setup/border";
import {
    denverToday,
    fieldErrors,
    finalSetup,
    initialSetup,
    previewSetup,
    reduceSetup,
    type SetupAction,
    type SetupState,
    stopsInside,
    suggestionChanges,
} from "@/live/setup/draft";
import {
    planSuggestion,
    reopenForm,
    type SuggestForm,
    suggestForm,
} from "@/live/setup/suggest-request";
import { parseCatalog, serviceDay } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const DAY = "2026-12-21";
const UNION = "33727";
const WEEKDAY_ONLY = "10287";
const square: Ring = [
    [-105.0, 39.7],
    [-104.95, 39.7],
    [-104.95, 39.75],
    [-105.0, 39.75],
    [-105.0, 39.7],
];

function sorted(setup: Setup | null) {
    return setup && { ...setup, routeIds: [...setup.routeIds].sort() };
}

function run(...actions: SetupAction[]): SetupState {
    return actions.reduce(
        (state, action) => reduceSetup(catalog, state, action),
        initialSetup(catalog, DAY),
    );
}

describe("setup draft", () => {
    test("uses the Denver calendar day for today", () => {
        expect(
            denverToday("America/Denver", new Date("2026-12-22T05:30:00Z")),
        ).toBe("2026-12-21");
        expect(
            denverToday("America/Denver", new Date("2026-12-22T07:30:00Z")),
        ).toBe("2026-12-22");
    });

    test("starts from the Medium preset and creates the same board for both teams", () => {
        const state = initialSetup(catalog, DAY);
        const setup = finalSetup(catalog, state);
        expect(sorted(setup)).toEqual(
            sorted(starterSetup(catalog, "medium", DAY)),
        );
        const result = createBoard(catalog, setup);
        expect(result.ok).toBe(true);
    });

    test("keeps the previous service date while the date field is wrong", () => {
        const state = run({ type: "date", date: "2030-01-01" });
        expect(fieldErrors(catalog, state.draft).date).toMatch(
            /Sep 27, 2026 to Mar 27, 2027/,
        );
        expect(finalSetup(catalog, state)).toBeNull();
        expect(previewSetup(catalog, state).date).toBe(DAY);
        expect(
            previewBoard(catalog, previewSetup(catalog, state)).issues,
        ).toEqual([]);

        expect(
            fieldErrors(catalog, run({ type: "date", date: "" }).draft).date,
        ).toBe("Choose the game date.");
        const outside = initialSetup(catalog, "2027-06-01");
        expect(outside.draft.date).toBe("2027-06-01");
        expect(outside.lastValidDate).toBe(catalog.validTo);
    });

    test("remembers line choices during date edits but freezes only scheduled lines", () => {
        const winter = run({ type: "date", date: "2027-01-04" });
        const draft = previewSetup(catalog, winter);
        const board = createBoard(catalog, draft);
        if (!board.ok) throw new Error("expected a playable January board");
        expect(finalSetup(catalog, winter)).toEqual(board.board.setup);
        const december = reduceSetup(catalog, winter, {
            type: "date",
            date: DAY,
        });
        for (const id of ["101D", "101T"]) {
            expect(draft.routeIds).toContain(id);
            expect(board.board.setup.routeIds).not.toContain(id);
            expect(board.board.routes.some((route) => route.id === id)).toBe(
                false,
            );
            expect(finalSetup(catalog, december)?.routeIds).toContain(id);
        }
    });

    test("accepts partial numbers without losing the preview", () => {
        const typing = run(
            { type: "hidingMinutes", value: "" },
            { type: "radiusMiles", value: "." },
        );
        expect(Object.keys(fieldErrors(catalog, typing.draft)).sort()).toEqual([
            "hidingMinutes",
            "radiusMiles",
        ]);
        expect(previewSetup(catalog, typing)).toMatchObject({
            hidingMinutes: 60,
            radiusMiles: 0.25,
        });
        expect(finalSetup(catalog, typing)).toBeNull();

        const done = reduceSetup(
            catalog,
            reduceSetup(catalog, typing, {
                type: "hidingMinutes",
                value: "45",
            }),
            { type: "radiusMiles", value: ".5" },
        );
        expect(finalSetup(catalog, done)).toMatchObject({
            hidingMinutes: 45,
            radiusMiles: 0.5,
        });
        for (const value of ["0", "181", "4.5", "x"]) {
            expect(
                fieldErrors(
                    catalog,
                    run({ type: "hidingMinutes", value }).draft,
                ).hidingMinutes,
            ).toBeDefined();
        }
        for (const value of ["0", "10.5", "-1", "1e1"]) {
            expect(
                fieldErrors(catalog, run({ type: "radiusMiles", value }).draft)
                    .radiusMiles,
            ).toBeDefined();
        }
    });

    test("basic settings keep a custom border", () => {
        const state = run(
            { type: "boundary", border: borderFromRing(square) },
            { type: "date", date: "2026-12-26" },
            { type: "hidingMinutes", value: "40" },
            { type: "radiusMiles", value: "0.3" },
        );
        expect(finalSetup(catalog, state)?.boundary).toEqual(square);
    });

    test("a size change replaces custom choices and can be undone", () => {
        const stop = previewBoard(catalog, previewSetup(catalog, run()))
            .stops[0];
        const custom = run(
            { type: "boundary", border: borderFromRing(square) },
            { type: "routes", ids: ["15"], on: true },
            { type: "stops", ids: [stop.id], excluded: true },
        );
        const small = reduceSetup(catalog, custom, {
            type: "size",
            size: "small",
        });
        expect(small.replaced?.lost).toEqual([
            "border",
            "routes",
            "exclusions",
        ]);
        expect(sorted(finalSetup(catalog, small))).toEqual(
            sorted(starterSetup(catalog, "small", DAY)),
        );
        expect(finalSetup(catalog, small)?.boundary).toEqual(SMALL_BOUNDARY);

        const undone = reduceSetup(catalog, small, { type: "undoSize" });
        expect(finalSetup(catalog, undone)).toEqual(
            finalSetup(catalog, custom),
        );

        const untouched = reduceSetup(catalog, run(), {
            type: "size",
            size: "small",
        });
        expect(untouched.replaced).toBeNull();
        const edited = reduceSetup(catalog, small, {
            type: "hidingMinutes",
            value: "20",
        });
        expect(edited.replaced).toBeNull();
    });

    test("keeps the start through other edits until the host clears it", () => {
        const plain = finalSetup(catalog, run());
        const start: SetupAction = { type: "start", id: UNION };
        expect(finalSetup(catalog, run(start))).toEqual({
            ...plain,
            startStopId: UNION,
        });

        const small = run(start, { type: "size", size: "small" });
        expect(small.replaced).toBeNull();
        const kept = run(
            start,
            { type: "routes", ids: ["0"], on: false },
            { type: "boundary", border: borderFromRing(SMALL_BOUNDARY) },
            { type: "stops", ids: [UNION], excluded: true },
            { type: "hidingMinutes", value: "45" },
            { type: "size", size: "small" },
        );
        for (const state of [
            small,
            kept,
            reduceSetup(catalog, kept, { type: "undoSize" }),
        ]) {
            expect(finalSetup(catalog, state)?.startStopId).toBe(UNION);
        }

        const moved = run(start, { type: "start", id: WEEKDAY_ONLY });
        expect(finalSetup(catalog, moved)?.startStopId).toBe(WEEKDAY_ONLY);
        const cleared = reduceSetup(catalog, moved, {
            type: "start",
            id: null,
        });
        expect(finalSetup(catalog, cleared)).toStrictEqual(plain);
    });

    test("blocks a start without service on the new date until it is fixed", () => {
        const start: SetupAction = { type: "start", id: WEEKDAY_ONLY };
        const saturday: SetupAction = { type: "date", date: "2026-12-26" };
        const stale = run(start, saturday);
        const preview = previewBoard(catalog, previewSetup(catalog, stale));
        expect(preview.issues.map((issue) => issue.path)).toEqual([
            "startStopId",
        ]);
        expect(preview.fit).toEqual(
            previewBoard(catalog, previewSetup(catalog, run(saturday))).fit,
        );
        expect(finalSetup(catalog, stale)).toBeNull();

        for (const [fix, startStopId] of [
            [{ type: "start", id: null }, undefined],
            [{ type: "start", id: UNION }, UNION],
            [{ type: "date", date: DAY }, WEEKDAY_ONLY],
        ] as [SetupAction, string | undefined][]) {
            const fixed = finalSetup(catalog, reduceSetup(catalog, stale, fix));
            expect(fixed).not.toBeNull();
            expect(fixed?.startStopId).toBe(startStopId);
        }

        const unknownDate = run(start, { type: "date", date: "2030-01-01" });
        const shown = previewSetup(catalog, unknownDate);
        expect(shown).toMatchObject({ date: DAY, startStopId: WEEKDAY_ONLY });
        expect(previewBoard(catalog, shown).issues).toEqual([]);
        expect(finalSetup(catalog, unknownDate)).toBeNull();
    });

    test("route and stop choices change the eligible stops", () => {
        const base = previewBoard(catalog, previewSetup(catalog, run()));
        const noRail = previewBoard(
            catalog,
            previewSetup(catalog, run({ type: "noRoutes" })),
        );
        expect(noRail.stops).toEqual([]);
        expect(noRail.issues.map((issue) => issue.code)).toEqual(["emptyGame"]);

        const rail = base.stops.find((stop) => stop.mode === "rail");
        if (!rail) throw new Error("expected a rail stop");
        const excluded = previewBoard(
            catalog,
            previewSetup(
                catalog,
                run({ type: "stops", ids: [rail.id], excluded: true }),
            ),
        );
        expect(excluded.stops.length).toBe(base.stops.length - 1);
        expect(excluded.excludedStops.map((stop) => stop.id)).toEqual([
            rail.id,
        ]);

        const busRoutes = serviceDay(catalog, DAY)
            .routes.filter((route) => route.mode === "bus")
            .map((route) => route.id);
        const allBus = previewBoard(
            catalog,
            previewSetup(
                catalog,
                run({ type: "routes", ids: busRoutes, on: true }),
            ),
        );
        expect(allBus.fit?.counts.bus).toBeGreaterThan(
            base.fit?.counts.bus ?? 0,
        );
    });

    test("stopsInside matches the board's border rule", () => {
        const day = serviceDay(catalog, DAY);
        const inside = stopsInside(day.stops, MEDIUM_BOUNDARY);
        const preview = previewBoard(
            catalog,
            previewSetup(
                catalog,
                run({
                    type: "routes",
                    ids: catalog.routes.map((route) => route.id),
                    on: true,
                }),
            ),
        );
        expect(preview.stops.length).toBe(inside.length);
    });
});

describe("suggested stops", () => {
    const day = serviceDay(catalog, DAY);
    const routeIds = day.routes.map((route) => route.id);
    const inside = stopsInside(day.stops, MEDIUM_BOUNDARY).map(({ id }) => id);
    const picks = inside.filter((_, i) => i % 40 === 0);
    const unpicked = inside.filter((_, i) => i % 40 !== 0);
    const suggest: SetupAction = { type: "suggest", stopIds: picks, routeIds };

    const then = (state: SetupState, ...actions: SetupAction[]) =>
        actions.reduce(
            (current, action) => reduceSetup(catalog, current, action),
            state,
        );
    const inGame = (state: SetupState) =>
        previewBoard(catalog, previewSetup(catalog, state))
            .stops.map(({ id }) => id)
            .sort();
    const plan = (state: SetupState, form: Partial<SuggestForm> = {}) =>
        planSuggestion(catalog, state, {
            ...suggestForm(state.draft.size),
            start: "varied",
            ...form,
        });
    function planned(state: SetupState, form?: Partial<SuggestForm>) {
        const result = plan(state, form);
        if (!result.ok) throw new Error(result.text);
        if (result.method !== "travel")
            throw new Error("expected a trip search");
        return { ...result, input: result.request.input };
    }

    test("considers every stop inside the border up to the size guide", () => {
        const medium = planned(run());
        expect(medium.input).toMatchObject({
            limit: 500,
            hidingMinutes: 60,
            radiusMiles: 0.25,
            start: { kind: "varied" },
        });
        expect(medium.input.candidates.map(({ id }) => id)).toEqual(inside);

        const small = planned(run({ type: "size", size: "small" }));
        expect(small.request.date).toBe(DAY);
        expect(small.input).toMatchObject({ limit: 100, hidingMinutes: 30 });
        expect(small.input.candidates).toHaveLength(
            stopsInside(day.stops, SMALL_BOUNDARY).length,
        );
        expect(small.input.candidates.some((stop) => stop.mode === "bus")).toBe(
            true,
        );
    });

    test("can stay on the selected routes", () => {
        const { input, routeIds } = planned(
            run({ type: "size", size: "small" }),
            { chosenRoutesOnly: true },
        );
        expect(routeIds).toEqual([]);
        expect(input.candidates).toHaveLength(31);
        expect(input.candidates.every((stop) => stop.mode === "rail")).toBe(
            true,
        );
    });

    test("uses one exact stop and Denver departure time", () => {
        const stop = day.stops.find((stop) => stop.direction === "E");
        const { input } = planned(run(), {
            start: "fixed",
            startId: stop?.id,
            time: "13:05",
        });
        expect(input.start).toEqual({
            kind: "fixed",
            stop,
            departureMinutes: 785,
        });
    });

    test("explains why it can't suggest stops yet", () => {
        const fixed = { start: "fixed", startId: day.stops[0].id } as const;
        const empty: Ring = [
            [-105.0, 41],
            [-104.9, 41],
            [-104.9, 41.1],
            [-105.0, 41],
        ];
        for (const [state, form, field, text] of [
            [run({ type: "date", date: "" }), {}, undefined, /game date/],
            [
                run({ type: "date", date: "2030-01-01" }),
                {},
                undefined,
                /schedule here covers/,
            ],
            [
                run({ type: "hidingMinutes", value: "0" }),
                {},
                undefined,
                /whole minutes/,
            ],
            [run(), { limit: "501" }, "limit", /100 to 500 for Medium/],
            [run(), { limit: "99" }, "limit", /100 to 500 for Medium/],
            [run(), { limit: "" }, "limit", /100 to 500 for Medium/],
            [run(), { ...fixed, startId: null }, "start", /where hiders start/],
            [run(), { ...fixed, startId: "gone" }, "start", /where hiders/],
            [run(), { ...fixed, time: "" }, "time", /time hiders leave/],
            [
                run({ type: "boundary", border: borderFromRing(empty) }),
                {},
                undefined,
                /inside the border/,
            ],
            [
                run({ type: "noRoutes" }),
                { chosenRoutesOnly: true },
                undefined,
                /selected routes/,
            ],
        ] as const) {
            const result = plan(state, form);
            expect(result).toMatchObject({ ok: false, field });
            expect(!result.ok && result.text).toMatch(text);
        }
    });

    test("creates exactly the previewed stops with an ordinary setup", () => {
        const manual = picks[0];
        const state = run(
            { type: "stops", ids: [manual], excluded: true },
            suggest,
        );
        const setup = finalSetup(catalog, state);
        const result = createBoard(catalog, setup);
        if (!setup || !result.ok) throw new Error("expected a playable board");
        expect(result.board.stops.map(({ id }) => id).sort()).toEqual(
            picks.slice(1).sort(),
        );
        expect(inGame(state)).toEqual(picks.slice(1).sort());
        expect(Object.keys(setup).sort()).toEqual(
            Object.keys(starterSetup(catalog, "medium", DAY)).sort(),
        );
        expect([...state.draft.excludedStopIds]).toEqual([manual]);
    });

    test("keeps added and removed stops when suggesting again", () => {
        const edited = run(
            suggest,
            { type: "stops", ids: [picks[0]], excluded: true },
            { type: "stops", ids: [unpicked[0]], excluded: false },
        );
        expect(inGame(edited)).toEqual([...picks.slice(1), unpicked[0]].sort());

        const again = planned(edited);
        const pool = again.input.candidates.map(({ id }) => id);
        expect(pool).toHaveLength(inside.length - 2);
        expect(pool).toContain(unpicked[1]);
        expect(pool).not.toContain(picks[0]);
        expect(again).toMatchObject({ kept: 1, input: { limit: 499 } });

        const replaced = then(edited, {
            type: "suggest",
            stopIds: [unpicked[1], unpicked[2]],
            routeIds,
        });
        expect(inGame(replaced)).toEqual(unpicked.slice(0, 3).sort());

        const crowded = then(edited, {
            type: "stops",
            ids: unpicked.slice(0, 120),
            excluded: false,
        });
        expect(plan(crowded, { limit: "120" })).toMatchObject({
            ok: false,
            field: "limit",
            text: expect.stringMatching(/raise the limit/i),
        });
    });

    test.each([
        ["small", 100],
        ["medium", 500],
    ] as const)("gives a usable next step at the %s maximum", (size, max) => {
        const state = run({ type: "size", size });
        const ids = planned(state).input.candidates.map(({ id }) => id);
        const edits = then(
            state,
            { type: "suggest", stopIds: [ids[max]], routeIds },
            { type: "stops", ids: ids.slice(0, max), excluded: false },
        );
        expect(plan(edits)).toMatchObject({
            ok: false,
            text: expect.stringMatching(/exclude.*make room/i),
        });
        const freed = then(edits, {
            type: "stops",
            ids: [ids[0]],
            excluded: true,
        });
        expect(planned(freed).input.limit).toBe(1);
    });

    test("explains when every stop on the selected routes was restored by hand", () => {
        const small = run({ type: "size", size: "small" });
        const form = { chosenRoutesOnly: true };
        const ids = planned(small, form).input.candidates.map(({ id }) => id);
        const restored = then(
            small,
            { type: "suggest", stopIds: ids, routeIds: [] },
            { type: "stops", ids, excluded: true },
            { type: "stops", ids, excluded: false },
        );
        expect(plan(restored, form)).toMatchObject({
            ok: false,
            text: expect.stringMatching(/already added every/i),
        });
        expect(inGame(restored)).toEqual(ids.sort());
    });

    test("later setup changes mark the picks out of date without adding stops", () => {
        const state = run(suggest);
        expect(suggestionChanges(state)).toEqual([]);
        const wide: Ring = [
            [-105.4, 39.4],
            [-104.5, 39.4],
            [-104.5, 40.1],
            [-105.4, 40.1],
            [-105.4, 39.4],
        ];
        for (const [action, changed] of [
            [{ type: "date", date: "2026-12-26" }, "game date"],
            [{ type: "hidingMinutes", value: "90" }, "hiding time"],
            [{ type: "radiusMiles", value: "0.5" }, "zone radius"],
            [{ type: "boundary", border: borderFromRing(wide) }, "border"],
            [{ type: "routes", ids: ["15"], on: false }, "routes"],
            [{ type: "start", id: UNION }, "start"],
        ] as [SetupAction, string][]) {
            const after = then(state, action);
            expect(suggestionChanges(after)).toEqual([changed]);
            const stops = inGame(after);
            expect(stops.length).toBeGreaterThan(0);
            expect(stops.filter((id) => !picks.includes(id))).toEqual([]);
        }
        expect(
            suggestionChanges(
                then(
                    state,
                    { type: "hidingMinutes", value: "90" },
                    { type: "hidingMinutes", value: "60" },
                ),
            ),
        ).toEqual([]);
    });

    test("a different start marks the picks out of date even when the stops match", () => {
        const state = run({ type: "start", id: UNION }, suggest);
        expect(suggestionChanges(state)).toEqual([]);
        for (const id of [WEEKDAY_ONLY, null]) {
            const moved = then(state, { type: "start", id });
            expect(suggestionChanges(moved)).toEqual(["start"]);
            expect(inGame(moved)).toEqual(inGame(state));
            const back = then(moved, { type: "start", id: UNION });
            expect(suggestionChanges(back)).toEqual([]);
        }
        const undone = then(state, { type: "undoSuggestion" });
        expect(finalSetup(catalog, undone)?.startStopId).toBe(UNION);
    });

    test("using stops from one start makes it the game's start", () => {
        const used = run({ type: "start", id: UNION }, suggest, {
            ...suggest,
            startStopId: WEEKDAY_ONLY,
        });
        expect(finalSetup(catalog, used)?.startStopId).toBe(WEEKDAY_ONLY);
        expect(suggestionChanges(used)).toEqual([]);

        const varied = then(used, suggest);
        expect(finalSetup(catalog, varied)?.startStopId).toBe(WEEKDAY_ONLY);
        expect(suggestionChanges(varied)).toEqual([]);
    });

    test("undo restores the start the host chose last", () => {
        const fixed = { ...suggest, startStopId: WEEKDAY_ONLY };
        const undo: SetupAction = { type: "undoSuggestion" };
        const startAfter = (...actions: SetupAction[]) =>
            finalSetup(catalog, run(...actions, undo))?.startStopId;
        expect(startAfter(fixed)).toBeUndefined();
        expect(startAfter({ type: "start", id: UNION }, fixed)).toBe(UNION);
        expect(startAfter(fixed, { type: "start", id: UNION })).toBe(UNION);
        expect(startAfter(suggest, { type: "start", id: UNION }, fixed)).toBe(
            UNION,
        );
        expect(
            startAfter({ type: "start", id: UNION }, fixed, {
                type: "start",
                id: null,
            }),
        ).toBeUndefined();
    });

    test("the planner reopens with its method and the game's start", () => {
        const typed: SuggestForm = {
            ...suggestForm("medium"),
            start: "fixed",
            startId: WEEKDAY_ONLY,
            time: "13:05",
            limit: "200",
        };
        const chosen = run({ type: "start", id: UNION });
        expect(reopenForm(typed, chosen)).toEqual({
            ...typed,
            startId: UNION,
        });
        for (const start of ["spaced", "varied"] as const)
            expect(reopenForm({ ...typed, start }, chosen)).toMatchObject({
                start,
                startId: UNION,
            });
        const cleared = then(chosen, { type: "start", id: null });
        expect(reopenForm(typed, cleared)).toEqual({ ...typed, startId: null });
        const small = then(chosen, { type: "size", size: "small" });
        expect(reopenForm(typed, small)).toMatchObject({
            size: "small",
            limit: "100",
            start: "spaced",
            startId: UNION,
        });
    });

    test("a start without service leaves the suggested stops in place", () => {
        const saturday: SetupAction = { type: "date", date: "2026-12-26" };
        const stale = run(
            { type: "start", id: WEEKDAY_ONLY },
            suggest,
            saturday,
        );
        expect(finalSetup(catalog, stale)).toBeNull();
        expect(inGame(stale)).toEqual(inGame(run(suggest, saturday)));
        expect(inGame(stale).length).toBeGreaterThan(0);
    });

    test("undo brings back the routes and stops from before any suggestion", () => {
        const before = run({
            type: "stops",
            ids: [inside[0]],
            excluded: true,
        });
        const undone = then(
            before,
            suggest,
            { type: "stops", ids: [picks[1]], excluded: true },
            { type: "suggest", stopIds: unpicked.slice(0, 5), routeIds },
            { type: "hidingMinutes", value: "45" },
            { type: "undoSuggestion" },
        );
        expect(finalSetup(catalog, undone)).toEqual({
            ...finalSetup(catalog, before),
            hidingMinutes: 45,
        });
    });

    test("a size change says it replaces suggested stops and can undo that", () => {
        const state = run(suggest);
        const small = then(state, { type: "size", size: "small" });
        expect(small.replaced?.lost).toContain("suggestion");
        expect(inGame(small)).toHaveLength(31);
        expect(inGame(then(small, { type: "undoSize" }))).toEqual(
            inGame(state),
        );
    });
});

describe("border editor", () => {
    test("moves a corner back when a drag would cross an edge", () => {
        let editor = startEditor("edit", borderFromRing(square));
        editor = editorReducer(editor, {
            type: "drag",
            index: 0,
            to: [-104.9, 39.725],
        });
        expect(ringProblem(traceBorder(editor.corners).ring)).toBe(
            "selfIntersecting",
        );
        editor = editorReducer(editor, { type: "drop" });
        expect(editor.note).toBe("movedBack");
        expect(traceBorder(editor.corners).ring).toEqual(square);
        expect(editor.history).toEqual([]);

        editor = editorReducer(editor, {
            type: "drag",
            index: 0,
            to: [-105.01, 39.69],
        });
        editor = editorReducer(editor, { type: "drop" });
        expect(editor.corners[0].at).toEqual([-105.01, 39.69]);
        editor = editorReducer(editor, { type: "undo" });
        expect(traceBorder(editor.corners).ring).toEqual(square);
    });

    test("adds and removes corners without leaving an invalid border", () => {
        let editor = startEditor("edit", borderFromRing(square));
        editor = editorReducer(editor, { type: "insert", after: 0 });
        expect(editor.corners).toHaveLength(5);
        expect(editor.corners[1].at).toEqual([-104.975, 39.7]);
        expect(editor.selected).toBe(1);
        editor = editorReducer(editor, {
            type: "move",
            index: 1,
            to: [-104.975, 39.8],
        });
        expect(editor.note).toBe("crossing");
        expect(editor.corners[1].at).toEqual([-104.975, 39.7]);
        for (const index of [4, 1]) {
            editor = editorReducer(editor, { type: "remove", index });
        }
        expect(editor.corners).toHaveLength(3);
        editor = editorReducer(editor, { type: "remove", index: 0 });
        expect(editor.note).toBe("tooFew");
        expect(finishEdit(editor)).toEqual({
            ring: traceBorder(editor.corners).ring,
            corners: editor.corners,
        });
        editor = editorReducer(editor, { type: "reset", ring: SMALL_BOUNDARY });
        expect(finishEdit(editor)).toEqual(borderFromRing(SMALL_BOUNDARY));
    });

    test("draws a new border corner by corner", () => {
        let editor = startEditor("draw", borderFromRing(square));
        expect(editor.corners).toEqual([]);
        expect(finishEdit(editor)).toBe("tooFew");
        for (const at of [
            [-105, 39.7],
            [-104.9, 39.7],
            [-104.9, 39.8],
        ] as const) {
            editor = editorReducer(editor, { type: "append", at: [...at] });
        }
        editor = editorReducer(editor, {
            type: "append",
            at: [-104.95, 39.65],
        });
        expect(editor.note).toBe("crossing");
        editor = editorReducer(editor, { type: "append", at: [-104.9, 39.7] });
        expect(editor.note).toBe("duplicate");
        editor = editorReducer(editor, { type: "append", at: [-105, 39.8] });
        expect(editor.note).toBeNull();
        const saved = finishEdit(editor);
        if (typeof saved === "string") throw new Error(saved);
        expect(saved.ring).toEqual([
            [-105, 39.7],
            [-104.9, 39.7],
            [-104.9, 39.8],
            [-105, 39.8],
            [-105, 39.7],
        ]);

        let bowtie = startEditor("draw", borderFromRing(square));
        for (const at of [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
        ] as const) {
            bowtie = editorReducer(bowtie, { type: "append", at: [...at] });
        }
        expect(finishEdit(bowtie)).toBe("closingCrosses");
        bowtie = editorReducer(bowtie, { type: "undo" });
        expect(bowtie.corners).toHaveLength(3);
    });
});
