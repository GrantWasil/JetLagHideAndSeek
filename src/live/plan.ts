import { z } from "zod";

import {
    type Board,
    createBoard,
    type Issue,
    parseBoard,
    type Setup,
    setupIssues,
    setupSchema,
    SIZE_GUIDANCE,
} from "@/live/board";
import { type Catalog, MAX_STOPS } from "@/live/transit";

export const MAX_PLAY_DAYS = 21;
export const MAX_PICKED_STOPS = 900;
const DAY_MINUTES = 24 * 60;

const minute = z.number().int().min(0).max(DAY_MINUTES);
const dayShape = {
    date: setupSchema.shape.date,
    startMinute: minute,
    endMinute: minute,
};
const endsLater = (day: { startMinute: number; endMinute: number }) =>
    day.startMinute < day.endMinute;
const END_FIRST = {
    message: "The end time must be after the start time",
    path: ["endMinute"],
};

export const playDaySchema = z
    .object(dayShape)
    .strict()
    .refine(endsLater, END_FIRST);
export type PlayDay = z.infer<typeof playDaySchema>;

const suggestionMethod = z.enum(["spaced", "varied", "fixed"]);
export type SuggestionMethod = z.infer<typeof suggestionMethod>;

export const suggestionSettingsSchema = z
    .object({
        limit: z.number().int().min(1).max(SIZE_GUIDANCE.medium.stops[1]),
        chosenRoutesOnly: z.boolean(),
        start: suggestionMethod,
    })
    .strict();
export type SuggestionSettings = z.infer<typeof suggestionSettingsSchema>;

export const dayInputSchema = z
    .object({
        ...dayShape,
        stopIds: z
            .array(z.string().min(1).max(64))
            .min(1)
            .max(MAX_PICKED_STOPS)
            .refine((ids) => new Set(ids).size === ids.length, {
                message: "duplicate stop id",
            })
            .optional(),
    })
    .strict()
    .refine(endsLater, END_FIRST);
export type DayInput = z.infer<typeof dayInputSchema>;

const calendarOf = <T extends PlayDay>(day: z.ZodType<T>) =>
    z
        .array(day)
        .min(1)
        .max(MAX_PLAY_DAYS)
        .refine(
            (days) => new Set(days.map((day) => day.date)).size === days.length,
            { message: "duplicate date" },
        );

export const planInputSchema = z
    .object({
        days: calendarOf(dayInputSchema),
        suggestion: suggestionSettingsSchema.optional(),
    })
    .strict();
export type PlanInput = z.infer<typeof planInputSchema>;

export const dayKeySchema = z
    .string()
    .regex(/^(0|[1-9]\d{0,15})-\d{4}-\d{2}-\d{2}$/, "Invalid day key");

export const dayRefSchema = z
    .object({
        ...dayShape,
        key: dayKeySchema,
        count: z.number().int().min(1).max(MAX_STOPS),
    })
    .strict()
    .refine(endsLater, END_FIRST);
export type DayRef = z.infer<typeof dayRefSchema>;

export const gamePlanSchema = z
    .object({
        template: setupSchema,
        suggestion: suggestionSettingsSchema.optional(),
        days: calendarOf(dayRefSchema),
        version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        current: dayRefSchema,
    })
    .strict();
export type GamePlan = z.infer<typeof gamePlanSchema>;

export function dayRef(day: PlayDay, version: number, board: Board): DayRef {
    const { date, startMinute, endMinute } = day;
    return {
        date,
        startMinute,
        endMinute,
        key: `${version}-${date}`,
        count: board.stops.length,
    };
}

export function byDate(a: PlayDay, b: PlayDay): number {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

export function matchesDay(
    plan: GamePlan,
    { date, stopIds }: DayInput,
    board: Board,
): boolean {
    if (board.setup.date !== date || !plan.suggestion !== !stopIds) {
        return false;
    }
    if (!stopIds) return true;
    const picked = new Set(stopIds);
    return (
        board.stops.length === picked.size &&
        board.stops.every((stop) => picked.has(stop.id))
    );
}

function onCurrentFeed(
    catalog: Catalog,
    template: Setup,
    suggestion: SuggestionSettings | undefined,
): Setup {
    const routeIds = template.routeIds.filter((id) =>
        catalog.routeById.has(id),
    );
    const outdated =
        template.feedVersion !== catalog.feedVersion ||
        routeIds.length < template.routeIds.length;
    return {
        ...template,
        feedVersion: catalog.feedVersion,
        routeIds:
            outdated && suggestion && !suggestion.chosenRoutesOnly
                ? catalog.routes.map((route) => route.id)
                : routeIds,
        excludedStopIds: template.excludedStopIds.filter((id) =>
            catalog.stopIds.has(id),
        ),
    };
}

const invalid = (path: string, message: string) => ({
    ok: false as const,
    issues: [{ code: "invalidSetup" as const, path, message }],
});

export function createDayBoard(
    catalog: Catalog,
    template: Setup,
    day: Pick<DayInput, "date" | "stopIds">,
    suggestion?: SuggestionSettings,
): { ok: true; board: Board } | { ok: false; issues: Issue[] } {
    const { date, stopIds } = day;
    if (suggestion && !stopIds) {
        return invalid("stopIds", "a suggested day needs its reviewed stops");
    }
    if (!suggestion && stopIds) {
        return invalid("stopIds", "a manual day takes every eligible stop");
    }
    if (suggestion?.start === "fixed" && !template.startStopId) {
        return invalid("startStopId", "a fixed start needs a meeting stop");
    }
    const setup = { ...onCurrentFeed(catalog, template, suggestion), date };
    const eligible = createBoard(catalog, setup);
    if (!eligible.ok || !stopIds) return eligible;

    const eligibleIds = eligible.board.stops.map((stop) => stop.id);
    const known = new Set(eligibleIds);
    const unknown = stopIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
        return {
            ok: false,
            issues: unknown.map((id) => ({
                code: "unknownStop",
                path: "stopIds",
                message: `stop ${id} is not eligible on ${date}`,
            })),
        };
    }
    const picked = new Set(stopIds);
    return createBoard(catalog, {
        ...setup,
        excludedStopIds: [
            ...setup.excludedStopIds,
            ...eligibleIds.filter((id) => !picked.has(id)),
        ].sort(),
    });
}

/** Parsing puts the fields in one order, so equal maps give equal text. */
function mapText(board: Board): string {
    const { stops, routes, startStop } = parseBoard(board);
    return JSON.stringify([stops, routes, startStop]);
}

export function isDayCurrent(
    catalog: Catalog,
    { template, suggestion }: GamePlan,
    saved: Board,
): boolean {
    const canLoadLineMap = saved.feedVersion === catalog.feedVersion;
    if (!canLoadLineMap) return false;
    const { date } = saved.setup;
    const stopIds = suggestion && saved.stops.map((stop) => stop.id);
    const day = { date, stopIds };
    const result = createDayBoard(catalog, template, day, suggestion);
    return result.ok && mapText(result.board) === mapText(saved);
}

export function createPlan(
    catalog: Catalog,
    template: Setup,
    input: PlanInput,
):
    | { ok: true; plan: GamePlan; boards: Map<string, Board> }
    | { ok: false; issues: Issue[] } {
    const { suggestion } = input;
    const { issues } = setupIssues(catalog, template);
    const [first] = [...input.days].sort(byDate);
    if (first.date !== template.date) {
        issues.push({
            code: "invalidSetup",
            path: "date",
            message: `the first planned day is ${first.date}`,
        });
    }
    if (issues.length > 0) return { ok: false, issues };

    const version = 0;
    const days: DayRef[] = [];
    const boards = new Map<string, Board>();
    input.days.forEach((day, i) => {
        const result = createDayBoard(catalog, template, day, suggestion);
        if (!result.ok) {
            for (const issue of result.issues) {
                issues.push({ ...issue, path: `days.${i}.${issue.path}` });
            }
            return;
        }
        const ref = dayRef(day, version, result.board);
        days.push(ref);
        boards.set(ref.key, result.board);
    });
    if (issues.length > 0) return { ok: false, issues };
    days.sort(byDate);
    return {
        ok: true,
        plan: {
            template,
            ...(suggestion && { suggestion }),
            days,
            version,
            current: days[0],
        },
        boards,
    };
}
