import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createAnalysis } from "@/live/analysis";
import { type Board, createBoard, starterSetup } from "@/live/board";
import { parseAreas, parseLandmarks } from "@/live/geography";
import { elapsed, remaining, roundClock } from "@/live/play/clock";
import {
    type Draft,
    type DraftAction,
    type DraftEnv,
    fromQuestion,
    initialDraft,
    initialPlan,
    railNear,
    reduceDraft,
    reducePlan,
    stopPin,
    toQuestion,
    validOutcome,
} from "@/live/play/draft";
import { noticeBetween } from "@/live/play/notices";
import {
    fitWithin,
    inputProblem,
    jpegSize,
    stripJpeg,
    toBase64,
} from "@/live/play/photo";
import {
    answerFor,
    answerText,
    atlasOf,
    confirmedEvidence,
    describe as describeQuestion,
    divider,
    outcomeLabel,
    previewAnswers,
    shapesOf,
} from "@/live/play/questions";
import {
    buildAnswer,
    currentPick,
    emptyReply,
    PHOTO_CAPTION,
} from "@/live/play/reply";
import { placeName, searchStops } from "@/live/play/stops";
import {
    type ExchangeRecord,
    outcomesOf,
    type Question,
    questionSchema,
    type TeamView,
} from "@/live/protocol";
import { parseCatalog } from "@/live/transit";

const read = (file: string): unknown =>
    JSON.parse(readFileSync(`public-live/live/${file}`, "utf8"));

const catalog = parseCatalog(read("denver-transit.json"));
const geography = {
    areas: parseAreas(read("denver-areas.json")),
    landmarks: parseLandmarks(read("denver-landmarks.json")),
};

function smallBoard(): Board {
    const result = createBoard(
        catalog,
        starterSetup(catalog, "small", "2026-12-26"),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.board;
}

const board = smallBoard();
const analysis = createAnalysis(board, geography);
const atlas = atlasOf(board, analysis);
const env: DraftEnv = {
    atlas,
    nearby: (category, center, miles) =>
        analysis.places(category, center, miles),
    railNear: railNear(board.stops),
};
const union = board.stops.find((stop) => stop.name === "Union Station");
if (!union) throw new Error("Union Station missing from the Small board");

function stop(name: string) {
    const found = board.stops.find((item) => item.name === name);
    if (!found) throw new Error(`${name} missing`);
    return found;
}

function edit(draft: Draft, ...actions: DraftAction[]): Draft {
    return actions.reduce(reduceDraft, draft);
}

function question(draft: Draft): Question {
    const parsed = toQuestion(draft, env);
    if (!parsed.ok) throw new Error(parsed.problem);
    return parsed.question;
}

describe("question drafts", () => {
    const start = initialDraft(board);

    it("starts at Union Station with a one-mile radius that can be sent", () => {
        expect(start.point).toMatchObject({
            label: "Union Station",
            stopId: union.id,
        });
        expect(question(start)).toEqual({
            kind: "radius",
            center: { lat: union.lat, lng: union.lng },
            miles: 1,
        });
        expect(start.end.stopId).not.toBe(union.id);
    });

    it("keeps blank and broken distances as drafts with a reason", () => {
        expect(
            toQuestion(edit(start, { type: "miles", value: "" }), env),
        ).toEqual({
            ok: false,
            problem: "Enter a distance in miles.",
        });
        for (const value of ["0", "abc", "51", "-1", "1..2"]) {
            const parsed = toQuestion(
                edit(start, { type: "miles", value }),
                env,
            );
            expect(parsed.ok).toBe(false);
        }
        expect(
            question(edit(start, { type: "miles", value: ".5" })),
        ).toMatchObject({ miles: 0.5 });
    });

    it("needs two different thermometer points", () => {
        const same = edit(
            start,
            { type: "kind", kind: "thermometer" },
            { type: "target", target: "end" },
            { type: "pin", pin: start.point },
        );
        expect(toQuestion(same, env)).toEqual({
            ok: false,
            problem: "Move the end point away from the start.",
        });
        const moved = edit(
            same,
            { type: "target", target: "end" },
            {
                type: "pin",
                pin: stopPin(stop("Ball Arena / Elitch Gardens Station")),
            },
        );
        expect(question(moved)).toMatchObject({
            kind: "thermometer",
            from: { lat: union.lat },
            to: { lat: stop("Ball Arena / Elitch Gardens Station").lat },
        });
    });

    it("builds each matching subject from the form", () => {
        const matching = edit(start, { type: "kind", kind: "matching" });
        const routeId =
            board.routes.find((route) => route.code === "W")?.id ?? "";
        expect(question(edit(matching, { type: "route", routeId }))).toEqual({
            kind: "matching",
            at: { lat: union.lat, lng: union.lng },
            subject: { type: "route", routeId },
        });
        expect(
            toQuestion(edit(matching, { type: "route", routeId: "" }), env),
        ).toEqual({ ok: false, problem: "Choose a route." });
        const other = stop("Auraria West Campus Station");
        for (const topic of ["shared-route", "station-name-length"] as const) {
            expect(
                question(
                    edit(matching, {
                        type: "match",
                        topic,
                        stop: stopPin(other),
                    }),
                ),
            ).toEqual({
                kind: "matching",
                at: { lat: other.lat, lng: other.lng },
                subject: { type: topic, referenceStopId: other.id },
            });
        }
        const mapPin = {
            lat: union.lat + 0.001,
            lng: union.lng,
            label: "Map pin",
        };
        const unsnapped = edit(
            matching,
            { type: "match", topic: "shared-route" },
            { type: "pin", pin: mapPin },
        );
        expect(toQuestion(unsnapped, env)).toEqual({
            ok: false,
            problem: "Pick a stop on the map or in the list.",
        });
        expect(
            question(
                edit(matching, {
                    type: "match",
                    topic: "nearest-rail-station",
                }),
            ),
        ).toMatchObject({
            subject: {
                type: "nearest-rail-station",
                reference: { name: "Union Station" },
            },
        });
        expect(
            question(edit(matching, { type: "match", topic: "county" })),
        ).toMatchObject({ subject: { type: "county" } });
        expect(
            question(
                edit(
                    matching,
                    { type: "match", topic: "nearest-landmark" },
                    { type: "category", category: "library" },
                ),
            ),
        ).toMatchObject({
            subject: { type: "nearest-landmark", category: "library" },
        });
    });

    it("builds measuring and manual questions", () => {
        const measuring = edit(start, { type: "kind", kind: "measuring" });
        expect(question(measuring)).toMatchObject({
            kind: "measuring",
            subject: { type: "nearest-rail-station" },
        });
        expect(
            question(
                edit(
                    measuring,
                    { type: "measure", topic: "nearest-landmark" },
                    { type: "category", category: "park" },
                ),
            ),
        ).toMatchObject({
            subject: { type: "nearest-landmark", category: "park" },
        });
        for (const topic of ["county-border", "municipality-border"] as const) {
            expect(
                question(edit(measuring, { type: "measure", topic })),
            ).toEqual({
                kind: "measuring",
                at: { lat: union.lat, lng: union.lng },
                subject: { type: topic },
            });
        }
        const manual = edit(start, { type: "kind", kind: "manual" });
        expect(
            toQuestion(edit(manual, { type: "text", text: "   " }), env),
        ).toEqual({ ok: false, problem: "Write your question." });
        expect(
            question(
                edit(
                    manual,
                    {
                        type: "text",
                        text: " What color is the nearest bench? ",
                    },
                    { type: "requestPhoto", on: true },
                ),
            ),
        ).toEqual({
            kind: "manual",
            text: "What color is the nearest bench?",
            requestPhoto: true,
        });
    });

    it("offers real nearby places for tentacles and checks custom names", () => {
        const tentacles = edit(
            start,
            { type: "kind", kind: "tentacles" },
            { type: "category", category: "museum" },
            { type: "miles", value: "1" },
        );
        const built = question(tentacles);
        expect(built.kind).toBe("tentacles");
        if (built.kind !== "tentacles") return;
        expect(built.choices.length).toBeGreaterThan(1);
        expect(built.choices.length).toBeLessThanOrEqual(12);
        expect(new Set(built.choices.map((choice) => choice.name)).size).toBe(
            built.choices.length,
        );

        const custom = edit(tentacles, { type: "source", source: "custom" });
        expect(toQuestion(custom, env)).toEqual({
            ok: false,
            problem: "Add at least one place: tap Add place, then the map.",
        });
        const two = edit(
            custom,
            { type: "target", target: "choice" },
            { type: "pin", pin: { lat: 39.75, lng: -105.0, label: "Map pin" } },
            { type: "target", target: "choice" },
            { type: "pin", pin: stopPin(stop("Auraria West Campus Station")) },
        );
        expect(two.custom.map((place) => place.name)).toEqual([
            "Place 1",
            "Auraria West Campus Station",
        ]);
        expect(two.target).toBe("point");
        expect(
            toQuestion(
                edit(two, { type: "rename", id: two.custom[0].id, name: " " }),
                env,
            ),
        ).toEqual({ ok: false, problem: "Name every place." });
        expect(
            toQuestion(
                edit(two, {
                    type: "rename",
                    id: two.custom[0].id,
                    name: "Auraria West Campus Station",
                }),
                env,
            ),
        ).toEqual({
            ok: false,
            problem: "Give each place a different name.",
        });
        expect(
            question(edit(two, { type: "remove", id: two.custom[1].id })),
        ).toMatchObject({ choices: [{ name: "Place 1" }] });
    });

    it("reopens every kind of question as the same question", () => {
        const routeId = board.routes[0].id;
        const samples: Question[] = [
            { kind: "radius", center: { lat: 39.75, lng: -105 }, miles: 2.5 },
            {
                kind: "thermometer",
                from: { lat: union.lat, lng: union.lng },
                to: { lat: 39.74, lng: -104.99 },
            },
            {
                kind: "matching",
                at: { lat: union.lat, lng: union.lng },
                subject: { type: "route", routeId },
            },
            {
                kind: "matching",
                at: { lat: union.lat, lng: union.lng },
                subject: {
                    type: "station-name-length",
                    referenceStopId: union.id,
                },
            },
            {
                kind: "matching",
                at: { lat: 39.75, lng: -105 },
                subject: { type: "municipality" },
            },
            {
                kind: "measuring",
                at: { lat: 39.75, lng: -105 },
                subject: { type: "nearest-landmark", category: "zoo" },
            },
            {
                kind: "measuring",
                at: { lat: 39.75, lng: -105 },
                subject: { type: "county-border" },
            },
            {
                kind: "measuring",
                at: { lat: 39.75, lng: -105 },
                subject: { type: "municipality-border" },
            },
            {
                kind: "tentacles",
                center: { lat: 39.75, lng: -105 },
                miles: 1,
                choices: [
                    { name: "A", lat: 39.751, lng: -105 },
                    { name: "B", lat: 39.749, lng: -105 },
                ],
            },
            {
                kind: "manual",
                text: "Send a photo of the sky",
                requestPhoto: true,
            },
        ];
        for (const sample of samples) {
            expect(questionSchema.parse(sample)).toEqual(sample);
            expect(question(fromQuestion(sample, start, atlas))).toEqual(
                sample,
            );
        }
    });
});

describe("private trials", () => {
    const radius2: Question = {
        kind: "radius",
        center: { lat: union.lat, lng: union.lng },
        miles: 2,
    };

    it("counts the Union Station two-mile split as 9 inside and 24 outside", () => {
        const { choices, overlap } = previewAnswers(radius2, analysis, []);
        expect(choices.get("inside")?.size).toBe(9);
        expect(choices.get("outside")?.size).toBe(24);
        expect(overlap).toBe(2);
        expect(board.stops.length).toBe(31);
    });

    it("counts a zone that fits three outcomes just once", () => {
        const center = stop("Union Station");
        const onlyUnion = createAnalysis({ ...board, stops: [center] });
        const { choices, overlap } = previewAnswers(
            {
                kind: "tentacles",
                center,
                miles: 0.25,
                choices: [
                    { name: "West", lat: center.lat, lng: center.lng - 0.001 },
                    { name: "East", lat: center.lat, lng: center.lng + 0.001 },
                ],
            },
            onlyUnion,
            [],
        );
        expect(Array.from(choices.values(), (ids) => ids.size)).toEqual([
            1, 1, 1,
        ]);
        expect(overlap).toBe(1);
    });

    it("excludes ruled-out zones from the overlap", () => {
        const { choices, overlap } = previewAnswers(radius2, analysis, [
            { question: { ...radius2, miles: 1 }, answer: answerFor("inside") },
        ]);
        expect(choices.get("inside")?.size).toBe(4);
        expect(choices.get("outside")?.size).toBe(0);
        expect(overlap).toBe(0);
    });

    it("saves, combines, reopens and drops sent trials", () => {
        let plan = initialPlan(board);
        plan = reducePlan(plan, { type: "outcome", outcome: "inside" });
        plan = reducePlan(plan, {
            type: "save",
            question: radius2,
            outcome: "inside",
        });
        expect(plan.outcome).toBeNull();
        expect(plan.trials).toEqual([
            { id: 1, question: radius2, outcome: "inside", on: true },
        ]);
        plan = reducePlan(plan, { type: "toggle", id: 1 });
        expect(plan.trials[0].on).toBe(false);
        plan = reducePlan(plan, { type: "confirmedOnly", on: true });
        expect(plan.confirmedOnly).toBe(true);
        plan = reducePlan(plan, { type: "reopen", id: 1, atlas });
        expect(plan.trials).toEqual([]);
        expect(plan.draft).toMatchObject({ kind: "radius", miles: "2" });
        expect(plan.outcome).toBe("inside");
        expect(plan.confirmedOnly).toBe(false);
        plan = reducePlan(plan, {
            type: "save",
            question: radius2,
            outcome: "outside",
        });
        plan = reducePlan(plan, { type: "sent", question: { ...radius2 } });
        expect(plan.trials).toEqual([]);
    });

    it("drops a previewed outcome the edited question no longer offers", () => {
        const tentacles: Question = {
            kind: "tentacles",
            center: { lat: 39.75, lng: -105 },
            miles: 1,
            choices: [{ name: "A", lat: 39.75, lng: -105 }],
        };
        expect(validOutcome(tentacles, 0)).toBe(0);
        expect(validOutcome(tentacles, 3)).toBeNull();
        expect(validOutcome(radius2, "hotter")).toBeNull();
        expect(validOutcome(null, "inside")).toBeNull();
    });
});

describe("question text", () => {
    it("names stops, pins, routes and units", () => {
        expect(
            describeQuestion(
                {
                    kind: "radius",
                    center: { lat: union.lat, lng: union.lng },
                    miles: 0.5,
                },
                atlas,
            ).text,
        ).toBe("Are you within 0.5 mi of Union Station?");
        expect(
            placeName(board.stops, { lat: union.lat + 0.005, lng: union.lng }),
        ).toBe("the pin near Union Station");
        const routeId =
            board.routes.find((route) => route.code === "W")?.id ?? "";
        const route: Question = {
            kind: "matching",
            at: union,
            subject: { type: "route", routeId },
        };
        expect(describeQuestion(route, atlas).text).toBe(
            "Is your hiding stop served by the W Line?",
        );
        expect(
            outcomesOf(route).map((outcome) => outcomeLabel(route, outcome)),
        ).toEqual(["Yes", "No"]);
        const length: Question = {
            kind: "matching",
            at: union,
            subject: { type: "station-name-length", referenceStopId: union.id },
        };
        expect(describeQuestion(length, atlas).text).toContain(
            "“Union Station” (13 characters)",
        );
        expect(
            outcomesOf(length).map((outcome) => outcomeLabel(length, outcome)),
        ).toEqual(["Shorter", "Same length", "Longer"]);
        const county: Question = {
            kind: "matching",
            at: union,
            subject: { type: "county" },
        };
        expect(describeQuestion(county, atlas).hint).toBe(
            "That pin is in Denver.",
        );
    });

    it("tells hiders which line to measure and how far the seekers' pin is", () => {
        for (const [type, line] of [
            ["county-border", "county line"],
            ["municipality-border", "city or town limit"],
        ] as const) {
            const border: Question = {
                kind: "measuring",
                at: { lat: union.lat, lng: union.lng },
                subject: { type },
            };
            const rule = `Use your nearest ${line} inside the game, from either side. The outline alone doesn't count.`;
            const { text, hint } = describeQuestion(border, atlas);
            expect(text).toBe(
                `Are you closer to a ${line} than we are at Union Station?`,
            );
            expect(hint).toMatch(
                / That pin is \d+\.\d+ mi from its nearest one\.$/,
            );
            expect(hint?.startsWith(rule)).toBe(true);
            expect(describeQuestion(border, atlasOf(board)).hint).toBe(rule);
            expect(
                outcomesOf(border).map((outcome) =>
                    outcomeLabel(border, outcome),
                ),
            ).toEqual(["Closer", "Farther"]);
        }
    });

    it("labels tentacle choices, unable and text answers", () => {
        const tentacles: Question = {
            kind: "tentacles",
            center: union,
            miles: 1,
            choices: [{ name: "Art Museum", lat: 39.737, lng: -104.989 }],
        };
        expect(
            outcomesOf(tentacles).map((outcome) =>
                outcomeLabel(tentacles, outcome),
            ),
        ).toEqual(["Art Museum", "Outside the circle"]);
        expect(answerText(tentacles, { type: "choice", index: 0 })).toBe(
            "Art Museum",
        );
        expect(answerText(tentacles, { type: "unable" })).toBe(
            "Unable to answer",
        );
        expect(
            answerText(
                { kind: "manual", text: "?" },
                { type: "text", text: "Blue" },
            ),
        ).toBe("Blue");
    });

    it("draws the thermometer line, its divider and both ends", () => {
        const to = stop("Auraria West Campus Station");
        const shapes = shapesOf(
            { kind: "thermometer", from: union, to },
            atlas,
        );
        expect(shapes.points.map((point) => point.label)).toEqual([
            "Start",
            "End",
        ]);
        expect(shapes.lines).toHaveLength(2);
        const [a, b] = divider(union, to);
        const mid = {
            lat: (union.lat + to.lat) / 2,
            lng: (union.lng + to.lng) / 2,
        };
        expect((a.lat + b.lat) / 2).toBeCloseTo(mid.lat, 6);
        expect((a.lng + b.lng) / 2).toBeCloseTo(mid.lng, 6);
    });

    it("keeps only answered, fitting exchanges as evidence", () => {
        const exchanges: ExchangeRecord[] = [
            {
                seq: 1,
                question: { kind: "radius", center: union, miles: 1 },
                askedAt: 1,
                reply: {
                    answer: { type: "code", code: "inside" },
                    answeredAt: 2,
                },
            },
            {
                seq: 2,
                question: { kind: "radius", center: union, miles: 1 },
                askedAt: 3,
                reply: {
                    answer: { type: "code", code: "hotter" },
                    answeredAt: 4,
                },
            },
            {
                seq: 3,
                question: { kind: "radius", center: union, miles: 2 },
                askedAt: 5,
            },
        ];
        expect(confirmedEvidence(exchanges)).toEqual([
            {
                question: exchanges[0].question,
                answer: { type: "code", code: "inside" },
            },
        ]);
    });
});

describe("stop search", () => {
    it("finds stops by route code or name, rail before platforms by name", () => {
        const w = searchStops(board.stops, atlas.routeById, "w");
        const wId = board.routes.find((route) => route.code === "W")?.id ?? "";
        expect(w.length).toBeGreaterThan(0);
        expect(w.every((item) => item.routeIds.includes(wId))).toBe(true);
        expect(
            searchStops(board.stops, atlas.routeById, "W Line").map(
                (item) => item.id,
            ),
        ).toEqual(w.map((item) => item.id));
        expect(searchStops(board.stops, atlas.routeById, "union")[0].name).toBe(
            "Union Station",
        );
        expect(searchStops(board.stops, atlas.routeById, "zzzz")).toEqual([]);
        expect(searchStops(board.stops, atlas.routeById, "  ")).toEqual([]);
    });
});

describe("timers", () => {
    const base = {
        team: "a" as const,
        revision: 1,
        serverNow: 0,
        roundNumber: 1,
        hidingTeam: "a" as const,
        exchanges: [],
        history: [],
        role: "hider" as const,
    };

    it("counts down hiding, then waits at zero", () => {
        const view: TeamView = {
            ...base,
            phase: "hiding",
            startedAt: 0,
            deadline: 30 * 60_000,
        };
        expect(roundClock(view, 0, 30)).toEqual({
            label: "Hiding ends in",
            value: "30:00",
            late: false,
        });
        expect(roundClock(view, 30 * 60_000 - 1, 30).value).toBe("0:01");
        expect(roundClock(view, 30 * 60_000, 30)).toEqual({
            label: "Hiding time is up",
            value: "0:00",
            late: true,
        });
    });

    it("shows elapsed seeking time and the final catch time", () => {
        const seeking: TeamView = {
            ...base,
            phase: "seeking",
            startedAt: 0,
            deadline: 1000,
            seekingStartedAt: 1000,
        };
        expect(roundClock(seeking, 1000 + 3_725_999, 30).value).toBe("1:02:05");
        const done: TeamView = {
            ...seeking,
            phase: "finished",
            finishedAt: 1000 + 61_000,
        };
        expect(roundClock(done, 9_999_999, 30)).toEqual({
            label: "Found after",
            value: "1:01",
            late: false,
        });
        expect(roundClock({ ...base, phase: "lobby" }, 0, 45).value).toBe(
            "45:00",
        );
        expect(elapsed(-5)).toBe("0:00");
        expect(remaining(1)).toBe("0:01");
    });
});

describe("answers", () => {
    const manual: Question = {
        kind: "manual",
        text: "Photo of your view",
        requestPhoto: true,
    };
    const radius: Question = { kind: "radius", center: union, miles: 1 };

    it("allows a photo-only reply to a custom question with a caption", () => {
        expect(buildAnswer(manual, null, "", "  ", true)).toEqual({
            type: "text",
            text: PHOTO_CAPTION,
        });
        expect(buildAnswer(manual, null, "", "", false)).toBe(
            "Write an answer or add a photo.",
        );
        expect(buildAnswer(manual, null, "", " Trees ", false)).toEqual({
            type: "text",
            text: "Trees",
        });
        expect(
            buildAnswer(manual, { type: "unable" }, " too dark ", "x", false),
        ).toEqual({ type: "unable", note: "too dark" });
    });

    it("needs an explicit or suggested choice for map questions", () => {
        expect(buildAnswer(radius, null, "", "", false)).toBe(
            "Choose an answer.",
        );
        expect(
            buildAnswer(
                radius,
                { type: "outcome", outcome: "inside" },
                " near the edge ",
                "",
                false,
            ),
        ).toEqual({
            type: "code",
            code: "inside",
            note: "near the edge",
        });
        expect(
            buildAnswer(
                radius,
                { type: "outcome", outcome: "hotter" },
                "",
                "",
                false,
            ),
        ).toBe("Choose an answer.");
        const reply = emptyReply(1);
        const suggestion = {
            answer: { type: "code", code: "outside" } as const,
        };
        expect(currentPick(reply, suggestion)).toEqual({
            type: "outcome",
            outcome: "outside",
        });
        expect(
            currentPick({ ...reply, pick: { type: "unable" } }, suggestion),
        ).toEqual({ type: "unable" });
        expect(currentPick(reply, { answer: null })).toBeNull();
    });

    it("suggests only from the locked zone", () => {
        const radius2: Question = { kind: "radius", center: union, miles: 2 };
        expect(analysis.suggest(radius2, union.id).answer).toEqual({
            type: "code",
            code: "inside",
        });
    });
});

describe("photos", () => {
    function segment(marker: number, body: number[]): number[] {
        const length = body.length + 2;
        return [0xff, marker, length >> 8, length & 0xff, ...body];
    }
    const jfif = segment(
        0xe0,
        [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0],
    );
    const exif = segment(0xe1, [
        ...new TextEncoder().encode("Exif\0\0GPS-SECRET"),
    ]);
    const comment = segment(0xfe, [
        ...new TextEncoder().encode("from my phone"),
    ]);
    const frame = segment(0xc0, [8, 0x03, 0xc0, 0x05, 0x00, 1, 1, 0x11, 0]);
    const scan = [
        ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
        0x12,
        0x34,
        0xff,
        0xd9,
    ];

    it("removes camera metadata and comments before the image data", () => {
        const input = Uint8Array.from([
            0xff,
            0xd8,
            ...jfif,
            ...exif,
            ...comment,
            ...frame,
            ...scan,
        ]);
        const output = stripJpeg(input);
        expect(output).not.toBeNull();
        expect(Array.from(output ?? [])).toEqual([
            0xff,
            0xd8,
            ...jfif,
            ...frame,
            ...scan,
        ]);
        expect(
            new TextDecoder().decode(output ?? new Uint8Array()),
        ).not.toContain("GPS-SECRET");
        expect(jpegSize(output ?? new Uint8Array())).toEqual({
            width: 1280,
            height: 960,
        });
    });

    it("rejects files that aren't JPEG data", () => {
        expect(stripJpeg(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
        expect(
            stripJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])),
        ).toBeNull();
    });

    it("accepts phone photo types and rejects vector, video and huge files", () => {
        expect(
            inputProblem({
                type: "image/jpeg",
                name: "IMG_1.JPG",
                size: 3_000_000,
            }),
        ).toBeNull();
        expect(
            inputProblem({
                type: "image/heic",
                name: "IMG_2.HEIC",
                size: 2_000_000,
            }),
        ).toBeNull();
        expect(
            inputProblem({ type: "", name: "IMG_3.heif", size: 2_000_000 }),
        ).toBeNull();
        expect(
            inputProblem({ type: "image/svg+xml", name: "a.svg", size: 10 }),
        ).toBe("unsupported");
        expect(
            inputProblem({ type: "video/quicktime", name: "a.mov", size: 10 }),
        ).toBe("unsupported");
        expect(inputProblem({ type: "", name: "notes.txt", size: 10 })).toBe(
            "unsupported",
        );
        expect(
            inputProblem({ type: "image/png", name: "a.png", size: 0 }),
        ).toBe("undecodable");
        expect(
            inputProblem({
                type: "image/png",
                name: "a.png",
                size: 50 * 1024 * 1024,
            }),
        ).toBe("too-large");
    });

    it("fits within 1280 pixels and encodes plain base64", () => {
        expect(fitWithin(4032, 3024, 1280)).toEqual({
            width: 1280,
            height: 960,
        });
        expect(fitWithin(3024, 4032, 1280)).toEqual({
            width: 960,
            height: 1280,
        });
        expect(fitWithin(800, 600, 1280)).toEqual({ width: 800, height: 600 });
        const bytes = Uint8Array.from(
            { length: 70_000 },
            (_, i) => (i * 37) % 256,
        );
        expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    });
});

describe("notices", () => {
    const view = (patch: Partial<TeamView>): TeamView =>
        ({
            team: "b",
            revision: 1,
            serverNow: 0,
            roundNumber: 1,
            hidingTeam: "a",
            phase: "seeking",
            exchanges: [],
            history: [],
            role: "seeker",
            ...patch,
        }) as TeamView;
    const asked: ExchangeRecord = {
        seq: 1,
        question: { kind: "manual", text: "?" },
        askedAt: 5,
    };

    it("shows the latest action after missed polls and retires an answered question", () => {
        const lobby = view({ phase: "lobby" });
        const hiding = view({ phase: "hiding" });
        const asking = view({ exchanges: [asked] });
        expect(noticeBetween(lobby, hiding)).toEqual({ kind: "started" });
        expect(noticeBetween(hiding, view({}))).toEqual({ kind: "seeking" });
        expect(noticeBetween(hiding, asking)).toEqual({
            kind: "asked",
            seq: 1,
        });
        const answered = view({
            exchanges: [
                {
                    ...asked,
                    reply: {
                        answer: { type: "text", text: "Yes" },
                        answeredAt: 9,
                    },
                },
            ],
        });
        expect(noticeBetween(asking, answered)).toEqual({
            kind: "answered",
            seq: 1,
        });
        expect(noticeBetween(hiding, answered)).toEqual({
            kind: "answered",
            seq: 1,
        });
        expect(noticeBetween(answered, answered)).toBeNull();
        expect(noticeBetween(answered, view({ phase: "finished" }))).toEqual({
            kind: "found",
        });
        expect(noticeBetween(asking, view({ roundNumber: 2 }))).toBeNull();
    });
});
