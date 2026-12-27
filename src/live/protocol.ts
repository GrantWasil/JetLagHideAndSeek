import { z } from "zod";

import { HIDING_MINUTES, MAX_RADIUS_MILES, setupSchema } from "./board";
import { publicNameSchema } from "./directory";
import { dayInputSchema, dayKeySchema, gamePlanSchema } from "./plan";
import { entries } from "./questionBook";

export const GAME_LIFETIME_DAYS = 21;
export const GAME_LIFETIME_MS = GAME_LIFETIME_DAYS * 24 * 60 * 60 * 1000;
export const MAX_COMMAND_BYTES = 8192;
export const MAX_QUESTION_MILES = 50;
export const MAX_TENTACLE_CHOICES = 12;
export const MAX_QUESTIONS_PER_ROUND = 100;
export const MAX_SCORE_ENTRIES = 100;
export const MAX_ZONE_CHANGES = 100;
export const MAX_ADJUSTMENT_MINUTES = 600;
export const MAX_ADJUSTMENT_PERCENT = 100;

const CONTROL_CHARACTER = /\p{Cc}/u;
const CONTROL_CHARACTER_EXCEPT_NEWLINE = /(?!\n)\p{Cc}/u;

const label = (max: number) =>
    z
        .string()
        .trim()
        .min(1)
        .max(max)
        .refine((value) => !CONTROL_CHARACTER.test(value), {
            message: "Control characters are not allowed",
        });

const text = (max: number) =>
    z
        .string()
        .trim()
        .min(1)
        .max(max)
        .refine((value) => !CONTROL_CHARACTER_EXCEPT_NEWLINE.test(value), {
            message: "Control characters other than newlines are not allowed",
        });

const identifier = z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, "Invalid identifier");

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const timestampSchema = count;
export const teamIdSchema = z.enum(["a", "b"]);
export const roleSchema = z.enum(["hider", "seeker"]);
export const phaseSchema = z.enum(["lobby", "hiding", "seeking", "finished"]);
export const stationIdSchema = identifier;
export const nicknameSchema = label(24);

export const coordinateSchema = z
    .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
    })
    .strict();

export const namedPlaceSchema = coordinateSchema
    .extend({ name: label(80) })
    .strict();

const milesSchema = z.number().finite().positive().max(MAX_QUESTION_MILES);

export const landmarkCategorySchema = z.enum([
    "cinema",
    "consulate",
    "golf_course",
    "hospital",
    "library",
    "museum",
    "park",
    "peak",
    "theme_park",
    "zoo",
]);
export type LandmarkCategory = z.infer<typeof landmarkCategorySchema>;

const nearestLandmark = z
    .object({
        type: z.literal("nearest-landmark"),
        category: landmarkCategorySchema,
    })
    .strict();

const nearestPlaceSubject = <T extends string>(type: T) =>
    z
        .object({
            type: z.literal(type),
            reference: namedPlaceSchema.optional(),
        })
        .strict();

export const matchingSubjectSchema = z.discriminatedUnion("type", [
    nearestLandmark,
    z.object({ type: z.literal("municipality") }).strict(),
    z.object({ type: z.literal("county") }).strict(),
    z
        .object({
            type: z.literal("shared-route"),
            referenceStopId: stationIdSchema,
        })
        .strict(),
    z
        .object({
            type: z.literal("station-name-length"),
            referenceStopId: stationIdSchema,
        })
        .strict(),
    nearestPlaceSubject("nearest-rail-station"),
    z
        .object({
            type: z.literal("route"),
            routeId: identifier,
            name: label(80).optional(),
        })
        .strict(),
]);

export const measuringSubjectSchema = z.discriminatedUnion("type", [
    nearestLandmark,
    nearestPlaceSubject("nearest-rail-station"),
    nearestPlaceSubject("nearest-eligible-stop"),
    z.object({ type: z.literal("county-border") }).strict(),
    z.object({ type: z.literal("municipality-border") }).strict(),
]);

const catalogId = label(64).optional();
export const questionSchema = z
    .discriminatedUnion("kind", [
        z
            .object({
                catalogId,
                kind: z.literal("radius"),
                center: coordinateSchema,
                miles: milesSchema,
            })
            .strict(),
        z
            .object({
                catalogId,
                kind: z.literal("thermometer"),
                from: coordinateSchema,
                to: coordinateSchema,
            })
            .strict(),
        z
            .object({
                catalogId,
                kind: z.literal("matching"),
                at: coordinateSchema,
                subject: matchingSubjectSchema,
            })
            .strict(),
        z
            .object({
                catalogId,
                kind: z.literal("measuring"),
                at: coordinateSchema,
                subject: measuringSubjectSchema,
            })
            .strict(),
        z
            .object({
                catalogId,
                kind: z.literal("tentacles"),
                center: coordinateSchema,
                miles: milesSchema,
                choices: z
                    .array(namedPlaceSchema)
                    .min(1)
                    .max(MAX_TENTACLE_CHOICES)
                    .refine(
                        (choices) =>
                            new Set(choices.map((choice) => choice.name))
                                .size === choices.length,
                        { message: "Choice names must be unique" },
                    ),
            })
            .strict(),
        z
            .object({
                catalogId,
                kind: z.literal("manual"),
                text: text(500),
                requestPhoto: z.boolean().optional(),
            })
            .strict(),
    ])
    .refine(
        (q) =>
            q.kind !== "thermometer" ||
            q.from.lat !== q.to.lat ||
            q.from.lng !== q.to.lng,
        { message: "Choose two different points." },
    );

export type Question = z.infer<typeof questionSchema>;
export type QuestionKind = Question["kind"];

export const ANSWER_CODES = {
    radius: ["inside", "outside"],
    thermometer: ["hotter", "colder"],
    matching: ["same", "different"],
    measuring: ["closer", "farther"],
    tentacles: ["outside"],
    manual: [],
} as const satisfies Record<QuestionKind, readonly string[]>;

export const answerCodeSchema = z.enum([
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
]);

export type AnswerCode = z.infer<typeof answerCodeSchema>;

export function answerCodes(question: Question): readonly AnswerCode[] {
    if (
        question.kind === "matching" &&
        question.subject.type === "station-name-length"
    ) {
        return ["shorter", "same", "longer"];
    }
    return ANSWER_CODES[question.kind];
}

export function outcomesOf(question: Question): (AnswerCode | number)[] {
    if (question.kind === "tentacles") {
        return [...question.choices.map((_, index) => index), "outside"];
    }
    return [...answerCodes(question)];
}

const note = text(280).optional();

export const answerSchema = z.discriminatedUnion("type", [
    z
        .object({ type: z.literal("code"), code: answerCodeSchema, note })
        .strict(),
    z
        .object({
            type: z.literal("choice"),
            index: z
                .number()
                .int()
                .nonnegative()
                .max(MAX_TENTACLE_CHOICES - 1),
            note,
        })
        .strict(),
    z.object({ type: z.literal("text"), text: text(500) }).strict(),
    z
        .object({
            type: z.literal("unable"),
            note,
            photoUnavailable: z.literal(true).optional(),
        })
        .strict(),
    z.object({ type: z.literal("null") }).strict(),
    z.object({ type: z.literal("veto") }).strict(),
    z.object({ type: z.literal("remove") }).strict(),
    z.object({ type: z.literal("randomize") }).strict(),
]);

export type Answer = z.infer<typeof answerSchema>;

export function usesResponseCard(answer: Answer) {
    return (
        answer.type === "veto" ||
        answer.type === "remove" ||
        answer.type === "randomize"
    );
}

export function answerFits(question: Question, answer: Answer): boolean {
    switch (answer.type) {
        case "null": {
            if (question.kind === "matching" || question.kind === "measuring")
                return true;
            const family = entries.get(question.catalogId ?? "")?.family;
            return (
                question.kind === "manual" &&
                (family === "matching" || family === "measuring")
            );
        }
        case "randomize":
        case "remove":
            return !!question.catalogId;
        case "veto":
            return true;
        case "unable":
            return (
                !answer.photoUnavailable ||
                (question.kind === "manual" &&
                    !!question.requestPhoto &&
                    entries.get(question.catalogId ?? "")?.family === "photos")
            );
        case "text":
            return question.kind === "manual";
        case "choice":
            return (
                question.kind === "tentacles" &&
                answer.index < question.choices.length
            );
        case "code":
            return answerCodes(question).includes(answer.code);
    }
}

export const amountSchema = z.discriminatedUnion("unit", [
    z
        .object({
            unit: z.literal("minutes"),
            value: z
                .number()
                .int()
                .min(-MAX_ADJUSTMENT_MINUTES)
                .max(MAX_ADJUSTMENT_MINUTES)
                .refine((value) => value !== 0, {
                    message: "Choose at least one minute",
                }),
        })
        .strict(),
    z
        .object({
            unit: z.literal("percent"),
            value: z.number().int().min(1).max(MAX_ADJUSTMENT_PERCENT),
        })
        .strict(),
]);

const reasonSchema = label(80);

const envelope = {
    id: z.string().uuid(),
    expectedRevision: count,
    by: nicknameSchema.optional(),
};

export const commandSchema = z.discriminatedUnion("type", [
    z
        .object({
            ...envelope,
            type: z.literal("start"),
            dayKey: dayKeySchema.optional(),
            expectedPlanVersion: count.optional(),
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("lock"),
            stationId: stationIdSchema,
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("ask"),
            question: questionSchema,
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("answer"),
            questionSeq: count.min(1),
            answer: answerSchema,
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("move"),
            minutes: z
                .number()
                .int()
                .min(HIDING_MINUTES.min)
                .max(HIDING_MINUTES.max),
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("resize-zone"),
            radiusMiles: z.number().finite().positive().max(MAX_RADIUS_MILES),
        })
        .strict(),
    z.object({ ...envelope, type: z.literal("finish") }).strict(),
    z.object({ ...envelope, type: z.literal("swap") }).strict(),
    z.object({ ...envelope, type: z.literal("pause") }).strict(),
    z.object({ ...envelope, type: z.literal("resume") }).strict(),
    z
        .object({
            ...envelope,
            type: z.literal("adjust"),
            roundNumber: count.min(1),
            amount: amountSchema,
            reason: reasonSchema,
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("revoke-adjustment"),
            roundNumber: count.min(1),
            seq: count.min(1),
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("save-day"),
            day: dayInputSchema,
            replaces: setupSchema.shape.date.optional(),
            expectedPlanVersion: count,
            feedVersion: setupSchema.shape.feedVersion,
        })
        .strict(),
    z
        .object({
            ...envelope,
            type: z.literal("remove-day"),
            date: setupSchema.shape.date,
            expectedPlanVersion: count,
        })
        .strict(),
]);

export type Command = z.infer<typeof commandSchema>;
export type CommandType = Command["type"];
export type TeamId = z.infer<typeof teamIdSchema>;
export type Role = z.infer<typeof roleSchema>;
export type Phase = z.infer<typeof phaseSchema>;

export const lockRecordSchema = z
    .object({
        stationId: stationIdSchema,
        lockedAt: timestampSchema,
        lockedBy: nicknameSchema.optional(),
    })
    .strict();

export const replyRecordSchema = z
    .object({
        answer: answerSchema,
        answeredAt: timestampSchema,
        answeredBy: nicknameSchema.optional(),
        replacementId: catalogId,
    })
    .strict();

export const exchangeRecordSchema = z
    .object({
        seq: count.min(1),
        question: questionSchema,
        askedAt: timestampSchema,
        askedBy: nicknameSchema.optional(),
        reply: replyRecordSchema.optional(),
    })
    .strict();

export const pauseSchema = z
    .object({
        startedAt: timestampSchema,
        endedAt: timestampSchema.optional(),
    })
    .strict();

const signature = {
    team: teamIdSchema,
    at: timestampSchema,
    by: nicknameSchema.optional(),
};

export const adjustmentSchema = z
    .object({
        ...signature,
        seq: count.min(1),
        amount: amountSchema,
        reason: reasonSchema,
        revoked: z.object(signature).strict().optional(),
    })
    .strict();

export const scoreShape = {
    pauses: z.array(pauseSchema).max(MAX_SCORE_ENTRIES).optional(),
    adjustments: z.array(adjustmentSchema).max(MAX_SCORE_ENTRIES).optional(),
};

/** Both teams see a move, so it never names a stop. It is open until `endedAt`. */
export const moveRecordSchema = z
    .object({
        deadline: timestampSchema,
        startedAt: timestampSchema,
        endedAt: timestampSchema.optional(),
        /** Questions up to this one asked about the zone the hiders left. */
        lastSeq: count,
    })
    .strict();

/** Questions after `lastSeq` ask about a zone of this size. */
export const zoneSizeSchema = z
    .object({
        radiusMiles: z.number().finite().positive().max(MAX_RADIUS_MILES),
        changedAt: timestampSchema,
        lastSeq: count,
    })
    .strict();

export const zoneShape = {
    moves: z.array(moveRecordSchema).max(MAX_ZONE_CHANGES).optional(),
    zoneSizes: z.array(zoneSizeSchema).max(MAX_ZONE_CHANGES).optional(),
};

export const finishedRoundSchema = z
    .object({
        roundNumber: count.min(1),
        hidingTeam: teamIdSchema,
        startedAt: timestampSchema,
        deadline: timestampSchema,
        seekingStartedAt: timestampSchema,
        finishedAt: timestampSchema,
        exchanges: z.array(exchangeRecordSchema).max(MAX_QUESTIONS_PER_ROUND),
        ...scoreShape,
        moves: zoneShape.moves,
    })
    .strict();

export type LockRecord = z.infer<typeof lockRecordSchema>;
export type ReplyRecord = z.infer<typeof replyRecordSchema>;
export type ExchangeRecord = z.infer<typeof exchangeRecordSchema>;
export type Pause = z.infer<typeof pauseSchema>;
export type Amount = z.infer<typeof amountSchema>;
export type Adjustment = z.infer<typeof adjustmentSchema>;
export type MoveRecord = z.infer<typeof moveRecordSchema>;
export type ZoneSize = z.infer<typeof zoneSizeSchema>;
export type FinishedRound = z.infer<typeof finishedRoundSchema>;

export function openMove({
    moves,
}: {
    moves?: readonly MoveRecord[];
}): MoveRecord | undefined {
    const last = moves?.at(-1);
    return last && last.endedAt === undefined ? last : undefined;
}

const viewShape = {
    team: teamIdSchema,
    revision: count,
    serverNow: timestampSchema,
    roundNumber: count.min(1),
    hidingTeam: teamIdSchema,
    phase: phaseSchema,
    startedAt: timestampSchema.optional(),
    deadline: timestampSchema.optional(),
    seekingStartedAt: timestampSchema.optional(),
    finishedAt: timestampSchema.optional(),
    exchanges: z.array(exchangeRecordSchema).max(MAX_QUESTIONS_PER_ROUND),
    ...scoreShape,
    ...zoneShape,
    history: z.array(finishedRoundSchema),
    publicName: publicNameSchema.optional(),
    plan: gamePlanSchema.optional(),
    expiresAt: timestampSchema.optional(),
};

export const hiderViewSchema = z
    .object({
        ...viewShape,
        role: z.literal("hider"),
        lock: lockRecordSchema.optional(),
        leftStationId: stationIdSchema.optional(),
    })
    .strict();

export const seekerViewSchema = z
    .object({ ...viewShape, role: z.literal("seeker") })
    .strict();

export const teamViewSchema = z.discriminatedUnion("role", [
    hiderViewSchema,
    seekerViewSchema,
]);

export type HiderView = z.infer<typeof hiderViewSchema>;
export type SeekerView = z.infer<typeof seekerViewSchema>;
export type TeamView = z.infer<typeof teamViewSchema>;
