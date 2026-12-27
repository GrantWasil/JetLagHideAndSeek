import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createAnalysis } from "@/live/analysis";
import { createBoard, type Size, starterSetup } from "@/live/board";
import { parseAreas, parseLandmarks } from "@/live/geography";
import { canAsk } from "@/live/inquiry";
import {
    CATALOG,
    type CatalogContext,
    type CatalogEntry,
    prepare,
} from "@/live/play/catalog";
import {
    type DraftEnv,
    initialPlan,
    railNear,
    reducePlan,
    toQuestion,
} from "@/live/play/draft";
import type { DataStatus } from "@/live/play/hooks";
import { atlasOf } from "@/live/play/questions";
import { parseCatalog } from "@/live/transit";

const read = (file: string): unknown =>
    JSON.parse(readFileSync(`public-live/live/${file}`, "utf8"));

const transit = parseCatalog(read("denver-transit.json"));
const geography = {
    areas: parseAreas(read("denver-areas.json")),
    landmarks: parseLandmarks(read("denver-landmarks.json")),
};

function game(size: Size, placesStatus: DataStatus = "ready") {
    const made = createBoard(
        transit,
        starterSetup(transit, size, "2026-12-26"),
    );
    if (!made.ok) throw new Error(JSON.stringify(made.issues));
    const { board } = made;
    const ready = placesStatus === "ready";
    const analysis = createAnalysis(board, ready ? geography : undefined);
    const env: DraftEnv = {
        atlas: atlasOf(board, analysis),
        nearby: (category, center, miles) =>
            analysis.places(category, center, miles),
        railNear: railNear(board.stops),
    };
    const plan = initialPlan(board);
    const context: CatalogContext = {
        board,
        draft: plan.draft,
        env,
        analysis,
        placesStatus,
    };
    return { board, plan, context };
}

const entries = CATALOG.flatMap((group) => group.entries);

function entry(id: string): CatalogEntry {
    const found = entries.find((item) => item.id === id);
    if (!found) throw new Error(`${id} missing`);
    return found;
}

const small = game("small");
const medium = game("medium");
function pick(id: string, setup = medium) {
    const choice = prepare(entry(id), setup.context);
    if ("reason" in choice) throw new Error(choice.reason);
    const plan = reducePlan(setup.plan, {
        type: "fill",
        catalogId: id,
        fill: choice.fill,
    });
    return { plan, parsed: toQuestion(plan.draft, setup.context.env) };
}

describe("Denver question catalog", () => {
    it("accounts for every question, including unavailable ones", () => {
        expect(CATALOG.map(({ id, entries }) => [id, entries.length])).toEqual([
            ["matching", 20],
            ["measuring", 20],
            ["radar", 10],
            ["thermometer", 4],
            ["tentacles", 8],
            ["photos", 18],
        ]);
        expect(new Set(entries.map((item) => item.id)).size).toBe(80);
    });

    it.each([
        ["small", [18, 20, 10, 2, 0, 6]],
        ["medium", [18, 20, 10, 3, 4, 14]],
    ] as const)(
        "filters the %s starter board and prepares each available question",
        (size, counts) => {
            const setup = size === "small" ? small : medium;
            const { context } = setup;
            expect(
                CATALOG.map(
                    ({ entries }) =>
                        entries.filter(
                            (item) => "fill" in prepare(item, context),
                        ).length,
                ),
            ).toEqual(counts);
            for (const group of CATALOG) {
                for (const item of group.entries) {
                    const choice = prepare(item, context);
                    if ("reason" in choice) continue;
                    let { draft } = pick(item.id, setup).plan;
                    if (draft.kind === "manual")
                        draft = {
                            ...draft,
                            text: draft.text.replaceAll("___", "Union Station"),
                        };
                    if (draft.kind === "radius" && !draft.miles)
                        draft = { ...draft, miles: "2" };
                    if (draft.kind === "thermometer")
                        draft = {
                            ...draft,
                            end: { lat: 39.53, lng: -105, label: "South" },
                        };
                    const parsed = toQuestion(draft, context.env);
                    if (!parsed.ok)
                        throw new Error(item.id + " " + parsed.problem);
                    const q = parsed.question;
                    expect(q.catalogId).toBe(item.id);
                    expect(canAsk(q, [], size), item.id).toBe(true);
                    expect(context.analysis.available(q), item.id).toBe(
                        choice.fill.kind !== "manual",
                    );
                    expect(
                        q.kind === "manual" && !!q.requestPhoto,
                        item.id,
                    ).toBe(group.id === "photos");
                }
            }
        },
    );

    it("uses Denver county and city levels for matching and border distances", () => {
        for (const [level, type] of [
            [1, "county"],
            [2, "municipality"],
        ] as const) {
            expect(pick("match-admin-" + level).parsed).toMatchObject({
                ok: true,
                question: { kind: "matching", subject: { type } },
            });
            expect(pick("measure-admin-" + level).parsed).toMatchObject({
                ok: true,
                question: {
                    kind: "measuring",
                    subject: { type: `${type}-border` },
                },
            });
        }
        for (const id of ["match-admin-3", "match-admin-4"]) {
            expect(prepare(entry(id), medium.context)).toMatchObject({
                reason: expect.stringContaining("two divisions"),
            });
        }
    });

    it.each([
        ["1", "county border"],
        ["2", "city or town limit"],
    ])(
        "asks for the division %s border distance by hand when the map can't compare it",
        (level, line) => {
            const id = `measure-admin-${level}`;
            const { context, plan } = medium;
            const outside = {
                lat: 38.8339,
                lng: -104.8214,
                label: "Colorado Springs",
            };
            const cases = [
                { ...context, draft: { ...plan.draft, point: outside } },
                game("medium", "loading").context,
                game("medium", "failed").context,
            ];
            const notes = [
                "No map comparison for this pin.",
                "Place data is still loading.",
                "Place data didn't load.",
            ];
            for (const [i, setup] of cases.entries()) {
                const choice = prepare(entry(id), setup);
                expect(choice).toEqual({
                    fill: {
                        kind: "manual",
                        text: `Are you closer to a ${line} than we are? We're ___ mi from the nearest one inside the game.`,
                        requestPhoto: false,
                    },
                    note: notes[i],
                });
                if ("reason" in choice) return;
                const filled = reducePlan(plan, {
                    type: "fill",
                    fill: choice.fill,
                });
                expect(toQuestion(filled.draft, setup.env)).toMatchObject({
                    ok: false,
                    problem: expect.stringContaining("blank"),
                });
            }
        },
    );

    it("lets teams verify airports and report missing targets on either board", () => {
        for (const { context } of [small, medium]) {
            for (const id of [
                "match-airport",
                "measure-airport",
                "measure-coast",
                "measure-high-speed",
                "measure-international",
                "match-landmass",
            ]) {
                expect(prepare(entry(id), context)).toMatchObject({
                    fill: { kind: "manual" },
                });
            }
        }
    });

    it("keeps the official yes/no transit and station prompts separate from the custom comparisons", () => {
        for (const id of [
            "match-transit-line",
            "match-name-length",
            "radar-100",
        ]) {
            const { plan } = pick(id);
            expect(plan.draft.kind).toBe("manual");
            const edited = reducePlan(plan, {
                type: "edit",
                action: { type: "text", text: "Are you on the E line?" },
            });
            expect(toQuestion(edited.draft, medium.context.env)).toEqual({
                ok: true,
                question: {
                    kind: "manual",
                    catalogId: id,
                    text: "Are you on the E line?",
                },
            });
        }
        expect(pick("radar-0.25").parsed).toMatchObject({
            question: { kind: "radius", miles: 0.25 },
        });
        expect(pick("radar-choose").parsed.ok).toBe(false);
    });

    it("checks the thermometer minimum after pin edits without limiting custom comparisons", () => {
        const { plan, parsed } = pick("thermometer-10");
        expect(parsed).toMatchObject({
            ok: false,
            problem: expect.stringContaining("10 mi"),
        });
        const swap = reducePlan(plan, {
            type: "edit",
            action: { type: "swap" },
        });
        expect(toQuestion(swap.draft, medium.context.env).ok).toBe(false);
        const custom = reducePlan(swap, {
            type: "edit",
            action: { type: "kind", kind: "thermometer" },
        });
        expect(toQuestion(custom.draft, medium.context.env).ok).toBe(true);
    });

    it.each(["loading", "failed"] as const)(
        "uses editable text for missing data while places are %s",
        (status) => {
            const setup = game("medium", status);
            for (const id of [
                "match-admin-1",
                "measure-park",
                "tentacles-museum",
            ]) {
                expect(pick(id, setup).plan.draft).toMatchObject({
                    kind: "manual",
                    requestPhoto: false,
                });
            }
            expect(pick("measure-rail", setup).parsed).toMatchObject({
                ok: true,
                question: { kind: "measuring" },
            });
        },
    );

    it("falls back to text when there is nothing on the board to measure", () => {
        const board = {
            ...medium.board,
            stops: medium.board.stops.filter((s) => s.mode === "bus"),
        };
        const analysis = createAnalysis(board, {
            ...geography,
            landmarks: { ...geography.landmarks, landmarks: [] },
        });
        for (const id of ["measure-rail", "measure-zoo", "match-museum"]) {
            const result = prepare(entry(id), {
                ...medium.context,
                board,
                analysis,
            });
            expect(result).toMatchObject({
                fill: {
                    kind: "manual",
                    text: expect.not.stringContaining("undefined"),
                },
            });
        }
    });

    it("offers a complete question even when the circle exceeds the place limit", () => {
        const { context } = medium;
        const point = {
            lat: 39.741184,
            lng: -104.989239,
            label: "15th St & Cleveland Pl",
        };
        const item = entry("tentacles-museum");
        expect(prepare(item, context)).toMatchObject({
            fill: { kind: "tentacles", miles: "1" },
        });
        expect(
            prepare(item, { ...context, draft: { ...context.draft, point } }),
        ).toMatchObject({
            fill: { kind: "manual", text: expect.stringContaining("museum") },
            note: expect.stringContaining("12"),
        });
    });
});

describe("official identity", () => {
    it("keeps a question's identity through a pin change, saved trial and manual fallback", () => {
        const { board, context } = small;
        const plan = pick("measure-admin-2", small).plan;
        const other = board.stops.find((x) => x.name === "Oak Station")!;
        const moved = reducePlan(plan, {
            type: "edit",
            action: {
                type: "pin",
                pin: { lat: other.lat, lng: other.lng, label: other.name },
            },
        });
        const parsed = toQuestion(moved.draft, context.env);
        if (!parsed.ok) throw new Error(parsed.problem);
        expect(parsed.question.catalogId).toBe("measure-admin-2");
        const saved = reducePlan(moved, {
            type: "save",
            question: parsed.question,
            outcome: "closer",
        });
        const reopened = reducePlan(saved, {
            type: "reopen",
            id: saved.trials[0].id,
            atlas: context.env.atlas,
        });
        expect(toQuestion(reopened.draft, context.env)).toEqual(parsed);
        const unavailable = game("small", "failed");
        const manual = pick("measure-admin-2", unavailable).plan;
        const complete = reducePlan(manual, {
            type: "edit",
            action: {
                type: "text",
                text: manual.draft.text.replace("___", "2.53"),
            },
        });
        expect(
            toQuestion(complete.draft, unavailable.context.env),
        ).toMatchObject({
            question: { kind: "manual", catalogId: "measure-admin-2" },
        });
    });

    it("treats subject edits as custom, and preserves the official choose-a-distance option", () => {
        const { context } = small;
        const county = pick("measure-admin-1", small).plan;
        const custom = reducePlan(county, {
            type: "edit",
            action: { type: "measure", topic: "municipality-border" },
        });
        const q = toQuestion(custom.draft, context.env);
        expect(q.ok && q.question.catalogId).toBeUndefined();
        const variable = pick("radar-choose", small).plan;
        const miles = reducePlan(variable, {
            type: "edit",
            action: { type: "miles", value: "7.5" },
        });
        expect(toQuestion(miles.draft, context.env)).toMatchObject({
            question: { catalogId: "radar-choose", miles: 7.5 },
        });
    });

    it("offers a null check when real borders miss the board", () => {
        const board = {
            ...small.board,
            setup: {
                ...small.board.setup,
                boundary: [
                    [-105.01, 39.74],
                    [-104.99, 39.74],
                    [-104.99, 39.76],
                    [-105.01, 39.76],
                    [-105.01, 39.74],
                ] as [number, number][],
            },
        };
        const analysis = createAnalysis(board, geography);
        const context = { ...small.context, board, analysis };
        for (const id of ["measure-admin-1", "measure-admin-2"]) {
            const prepared = prepare(entry(id), context);
            expect(prepared).toMatchObject({
                fill: {
                    kind: "manual",
                    text: expect.stringContaining("null answer"),
                },
                note: expect.stringContaining("inside this game"),
            });
        }
    });
});
