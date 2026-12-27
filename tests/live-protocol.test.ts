import { describe, expect, it } from "vitest";

import {
    type Answer,
    answerFits,
    answerSchema,
    commandSchema,
    MAX_COMMAND_BYTES,
    MAX_TENTACLE_CHOICES,
    type Question,
    questionSchema,
} from "@/live/protocol";

const UNION = { lat: 39.7539, lng: -105.0002 };
const ID = "6f1c2a52-6d0e-4b5c-9a39-0f6a4f3b2a11";

const questions: Record<Question["kind"], Question[]> = {
    radius: [{ kind: "radius", center: UNION, miles: 3 }],
    thermometer: [
        {
            kind: "thermometer",
            from: UNION,
            to: { lat: 39.74, lng: -105.02 },
        },
    ],
    matching: [
        { kind: "matching", at: UNION, subject: { type: "municipality" } },
        { kind: "matching", at: UNION, subject: { type: "county" } },
        {
            kind: "matching",
            at: UNION,
            subject: { type: "shared-route", referenceStopId: "33727" },
        },
        {
            kind: "matching",
            at: UNION,
            subject: { type: "station-name-length", referenceStopId: "33727" },
        },
        {
            kind: "matching",
            at: UNION,
            subject: { type: "nearest-landmark", category: "museum" },
        },
        {
            kind: "matching",
            at: UNION,
            subject: {
                type: "nearest-rail-station",
                reference: { name: "Union Station", ...UNION },
            },
        },
        {
            kind: "matching",
            at: UNION,
            subject: { type: "route", routeId: "W", name: "W Line" },
        },
    ],
    measuring: [
        {
            kind: "measuring",
            at: UNION,
            subject: { type: "nearest-landmark", category: "park" },
        },
        {
            kind: "measuring",
            at: UNION,
            subject: { type: "nearest-rail-station" },
        },
        {
            kind: "measuring",
            at: UNION,
            subject: {
                type: "nearest-eligible-stop",
                reference: { name: "Federal Center", lat: 39.72, lng: -105.12 },
            },
        },
        { kind: "measuring", at: UNION, subject: { type: "county-border" } },
        {
            kind: "measuring",
            at: UNION,
            subject: { type: "municipality-border" },
        },
    ],
    tentacles: [
        {
            kind: "tentacles",
            center: UNION,
            miles: 1,
            choices: [
                { name: "Denver Art Museum", lat: 39.737, lng: -104.989 },
                { name: "History Colorado", lat: 39.736, lng: -104.987 },
            ],
        },
    ],
    manual: [
        { kind: "manual", text: "Can you see a mountain?\nBe honest." },
        { kind: "manual", text: "Show the sky.", requestPhoto: true },
    ],
};

describe("questionSchema", () => {
    it("rejects a thermometer without movement", () => {
        expect(
            questionSchema.safeParse({
                kind: "thermometer",
                from: UNION,
                to: UNION,
            }).success,
        ).toBe(false);
    });
    it.each(Object.entries(questions))("accepts every %s form", (_, list) => {
        for (const question of list) {
            expect(questionSchema.parse(question)).toEqual(question);
        }
    });

    it.each(["county-border", "municipality-border"])(
        "keeps a %s question to the seekers' pin",
        (type) => {
            for (const [kind, subject] of [
                ["matching", { type }],
                ["measuring", { type, miles: 1.2 }],
                [
                    "measuring",
                    { type, reference: { name: "Sheridan Blvd", ...UNION } },
                ],
            ] as const) {
                expect(
                    questionSchema.safeParse({ kind, at: UNION, subject })
                        .success,
                ).toBe(false);
            }
        },
    );

    it.each([
        ["latitude beyond a pole", { ...UNION, lat: 91 }],
        ["longitude beyond the antimeridian", { ...UNION, lng: -181 }],
        ["NaN latitude", { ...UNION, lat: Number.NaN }],
        ["infinite longitude", { ...UNION, lng: Number.POSITIVE_INFINITY }],
        ["extra precision field", { ...UNION, accuracy: 5 }],
    ])("rejects a coordinate with %s", (_, center) => {
        expect(
            questionSchema.safeParse({ kind: "radius", center, miles: 1 })
                .success,
        ).toBe(false);
    });

    it.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN, 51])(
        "rejects radius miles %s",
        (miles) => {
            expect(
                questionSchema.safeParse({
                    kind: "radius",
                    center: UNION,
                    miles,
                }).success,
            ).toBe(false);
        },
    );

    it("rejects existing map UI state and hypothetical answers", () => {
        for (const extra of [
            { drag: true },
            { color: "green" },
            { collapsed: false },
            { hidden: false },
            { within: true },
            { unit: "miles" },
        ]) {
            expect(
                questionSchema.safeParse({
                    kind: "radius",
                    center: UNION,
                    miles: 1,
                    ...extra,
                }).success,
            ).toBe(false);
        }
        expect(
            questionSchema.safeParse({
                kind: "matching",
                at: UNION,
                subject: { type: "county" },
                same: true,
            }).success,
        ).toBe(false);
    });

    it("rejects unknown kinds and unknown matching subjects", () => {
        expect(questionSchema.safeParse({ kind: "photo" }).success).toBe(false);
        expect(
            questionSchema.safeParse({
                kind: "matching",
                at: UNION,
                subject: { type: "airport" },
            }).success,
        ).toBe(false);
        expect(
            questionSchema.safeParse({
                kind: "measuring",
                at: UNION,
                subject: { type: "municipality" },
            }).success,
        ).toBe(false);
    });

    it("rejects malformed route identifiers", () => {
        for (const routeId of ["", " W", "W Line", "x".repeat(65), "W<b>"]) {
            expect(
                questionSchema.safeParse({
                    kind: "matching",
                    at: UNION,
                    subject: { type: "route", routeId },
                }).success,
            ).toBe(false);
        }
    });

    it("bounds tentacle choices and requires unique names", () => {
        const choice = (name: string) => ({ name, ...UNION });
        const tentacles = (choices: unknown[]) =>
            questionSchema.safeParse({
                kind: "tentacles",
                center: UNION,
                miles: 1,
                choices,
            }).success;
        expect(tentacles([])).toBe(false);
        expect(tentacles([choice("A"), choice("A")])).toBe(false);
        expect(
            tentacles(
                Array.from({ length: MAX_TENTACLE_CHOICES + 1 }, (_, i) =>
                    choice(`Museum ${i}`),
                ),
            ),
        ).toBe(false);
        expect(tentacles([{ ...choice("A"), osmId: 12 }])).toBe(false);
    });

    it("limits and cleans manual text", () => {
        expect(
            questionSchema.parse({ kind: "manual", text: "  Hi  " }),
        ).toEqual({ kind: "manual", text: "Hi" });
        for (const text of ["", "   ", "x".repeat(501), "bell\u0007", "a\tb"]) {
            expect(
                questionSchema.safeParse({ kind: "manual", text }).success,
            ).toBe(false);
        }
    });
});

describe("answers", () => {
    it("keeps stop-name comparisons distinct from yes or no matching", () => {
        const length = questionSchema.parse({
            kind: "matching",
            at: UNION,
            subject: { type: "station-name-length", referenceStopId: "33727" },
        });
        const line = questionSchema.parse({
            kind: "matching",
            at: UNION,
            subject: { type: "shared-route", referenceStopId: "33727" },
        });
        for (const code of ["shorter", "same", "longer", "different"]) {
            const reply = answerSchema.parse({ type: "code", code });
            expect(answerFits(length, reply)).toBe(code !== "different");
            expect(answerFits(line, reply)).toBe(
                code === "same" || code === "different",
            );
        }
    });

    const codes: Array<[Question["kind"], Answer["type"], string[]]> = [
        ["radius", "code", ["inside", "outside"]],
        ["thermometer", "code", ["hotter", "colder"]],
        ["matching", "code", ["same", "different"]],
        ["measuring", "code", ["closer", "farther"]],
        ["tentacles", "code", ["outside"]],
    ];

    it.each(codes)("%s accepts only its own codes", (kind, _, accepted) => {
        const [question] = questions[kind];
        for (const code of [
            "inside",
            "outside",
            "hotter",
            "colder",
            "same",
            "different",
            "closer",
            "farther",
            "shorter",
            "longer",
        ]) {
            const answer = answerSchema.parse({ type: "code", code });
            expect(answerFits(question, answer)).toBe(accepted.includes(code));
        }
    });

    it("tentacles accept an existing choice index only", () => {
        const [question] = questions.tentacles;
        const choice = (index: number) =>
            answerSchema.parse({ type: "choice", index });
        expect(answerFits(question, choice(0))).toBe(true);
        expect(answerFits(question, choice(1))).toBe(true);
        expect(answerFits(question, choice(2))).toBe(false);
        expect(answerFits(questions.radius[0], choice(0))).toBe(false);
        expect(
            answerSchema.safeParse({ type: "choice", index: 1.5 }).success,
        ).toBe(false);
        expect(
            answerSchema.safeParse({
                type: "choice",
                index: MAX_TENTACLE_CHOICES,
            }).success,
        ).toBe(false);
    });

    it("manual questions take text, structured questions never do", () => {
        const answer = answerSchema.parse({ type: "text", text: "Yes" });
        expect(answerFits(questions.manual[0], answer)).toBe(true);
        expect(answerFits(questions.radius[0], answer)).toBe(false);
        expect(
            answerFits(
                questions.manual[0],
                answerSchema.parse({ type: "code", code: "inside" }),
            ),
        ).toBe(false);
    });

    it("every kind accepts an explicit unable answer with a note", () => {
        const answer = answerSchema.parse({
            type: "unable",
            note: "Phone died near the platform",
        });
        for (const list of Object.values(questions)) {
            for (const question of list) {
                expect(answerFits(question, answer)).toBe(true);
            }
        }
    });

    it("never carries GPS, question controls, or oversized notes", () => {
        for (const answer of [
            { type: "code", code: "inside", lat: 39.7, lng: -105 },
            { type: "code", code: "inside", question: questions.radius[0] },
            { type: "code", code: "inside", within: true },
            { type: "code", code: "inside", note: "x".repeat(281) },
            { type: "text", text: "Yes", note: "extra" },
            { type: "auto" },
        ]) {
            expect(answerSchema.safeParse(answer).success).toBe(false);
        }
    });
});

describe("commandSchema", () => {
    const base = { id: ID, expectedRevision: 3 };

    it("accepts every command type with optional trimmed nickname", () => {
        const commands = [
            { ...base, type: "start" },
            { ...base, type: "lock", stationId: "34510" },
            { ...base, type: "ask", question: questions.radius[0] },
            {
                ...base,
                type: "answer",
                questionSeq: 1,
                answer: { type: "code", code: "inside" },
            },
            { ...base, type: "finish" },
            { ...base, type: "swap" },
        ];
        for (const command of commands) {
            expect(commandSchema.parse(command)).toEqual(command);
        }
        expect(
            commandSchema.parse({ ...base, type: "start", by: "  Mom " }).by,
        ).toBe("Mom");
    });

    it.each([
        ["a non-UUID id", { ...base, id: "retry-1", type: "start" }],
        ["a missing revision", { id: ID, type: "start" }],
        [
            "a negative revision",
            { ...base, expectedRevision: -1, type: "start" },
        ],
        [
            "a fractional revision",
            { ...base, expectedRevision: 1.5, type: "start" },
        ],
        ["a client clock", { ...base, type: "start", now: 1 }],
        ["an unknown type", { ...base, type: "ready" }],
        [
            "a draft flag",
            {
                ...base,
                type: "ask",
                question: questions.radius[0],
                draft: true,
            },
        ],
        [
            "a hypothetical answer",
            {
                ...base,
                type: "ask",
                question: questions.radius[0],
                answer: { type: "code", code: "inside" },
            },
        ],
        [
            "lock coordinates",
            { ...base, type: "lock", stationId: "34510", lat: 39.7, lng: -105 },
        ],
        [
            "a station name instead of an ID",
            { ...base, type: "lock", stationId: "Union Station" },
        ],
        [
            "a zero question sequence",
            {
                ...base,
                type: "answer",
                questionSeq: 0,
                answer: { type: "unable" },
            },
        ],
        ["a long nickname", { ...base, type: "start", by: "x".repeat(25) }],
        [
            "a control character nickname",
            { ...base, type: "start", by: "a\u0000" },
        ],
    ])("rejects %s", (_, command) => {
        expect(commandSchema.safeParse(command).success).toBe(false);
    });

    it("the largest valid command fits the request byte limit", () => {
        const wide = "\u{1F600}".repeat(250);
        const largest = [
            {
                ...base,
                by: "\u{1F600}".repeat(12),
                type: "ask",
                question: { kind: "manual", text: wide },
            },
            {
                ...base,
                by: "\u{1F600}".repeat(12),
                type: "ask",
                question: {
                    kind: "tentacles",
                    center: { lat: -89.123456789012, lng: -179.12345678901 },
                    miles: 49.123456789012,
                    choices: Array.from(
                        { length: MAX_TENTACLE_CHOICES },
                        (_, i) => ({
                            name: `${i}`.padEnd(40, "\u{1F600}"),
                            lat: -89.123456789012,
                            lng: -179.12345678901,
                        }),
                    ),
                },
            },
            {
                ...base,
                by: "\u{1F600}".repeat(12),
                type: "answer",
                questionSeq: Number.MAX_SAFE_INTEGER,
                answer: { type: "unable", note: "\u{1F600}".repeat(140) },
            },
        ];
        for (const command of largest) {
            const parsed = commandSchema.parse(command);
            expect(
                new TextEncoder().encode(JSON.stringify(parsed)).length,
            ).toBeLessThanOrEqual(MAX_COMMAND_BYTES);
        }
    });
});
