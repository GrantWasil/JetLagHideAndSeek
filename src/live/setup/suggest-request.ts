import { type Ring, type Setup, type Size, SIZE_GUIDANCE } from "@/live/board";
import type { SuggestionMethod, SuggestionSettings } from "@/live/plan";
import {
    borderFromRing,
    closeRing,
    type EditableBorder,
} from "@/live/setup/border";
import {
    fieldErrors,
    formatDate,
    previewSetup,
    type SetupState,
    SIZE_LABEL,
    stopsInside,
    suggestionChanges,
} from "@/live/setup/draft";
import {
    loadSnapRoads,
    METERS_PER_DEGREE,
    type Road,
} from "@/live/setup/roads";
import type { SpacingInput } from "@/live/setup/spacing";
import type { Found, PostedBorder } from "@/live/setup/start-plan";
import type { Start, SuggestHours } from "@/live/setup/suggest";
import type {
    SuggestMessage,
    SuggestReply,
    SuggestRequest,
} from "@/live/setup/suggest-worker";
import { type Catalog, type DayStop, serviceDay } from "@/live/transit";

const METERS_PER_MILE = 1609.344;
const PLAN_LIMIT: Record<Size, number> = { small: 45, medium: 150 };

export type SuggestMode = "inside" | "fromStart";

export interface SuggestForm {
    mode: SuggestMode;
    size: Size;
    limit: string;
    start: SuggestionMethod;
    startId: string | null;
    time: string;
    chosenRoutesOnly: boolean;
}

export type SuggestField = "limit" | "start" | "time";

export type SuggestSearch =
    | { method: "spaced"; input: SpacingInput }
    | { method: "travel"; request: SuggestRequest };

export type SuggestPlan =
    | ({ ok: true; routeIds: string[]; kept: number } & SuggestSearch)
    | { ok: false; text: string; field?: SuggestField };

export function suggestForm(
    size: Size,
    mode: SuggestMode = "inside",
): SuggestForm {
    const planning = mode === "fromStart";
    return {
        mode,
        size,
        limit: String(
            planning ? PLAN_LIMIT[size] : SIZE_GUIDANCE[size].stops[1],
        ),
        start: planning ? "fixed" : "spaced",
        startId: null,
        time: "10:00",
        chosenRoutesOnly: false,
    };
}

export function reopenForm(form: SuggestForm, state: SetupState): SuggestForm {
    const { size, startStopId } = state.draft;
    const current = form.size === size ? form : suggestForm(size);
    return {
        ...current,
        startId: startStopId ?? null,
        chosenRoutesOnly:
            current.chosenRoutesOnly ||
            suggestionChanges(state).includes("routes"),
    };
}

export function parseTime(text: string): number | null {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
    return match && Number(match[1]) * 60 + Number(match[2]);
}

const validHours = ({ startMinute, endMinute }: SuggestHours) =>
    Number.isInteger(startMinute) &&
    Number.isInteger(endMinute) &&
    startMinute >= 0 &&
    startMinute < endMinute &&
    endMinute <= 24 * 60;

function boxAround(stops: readonly DayStop[], radiusMiles: number): Ring {
    const lats = stops.map(({ lat }) => lat);
    const lngs = stops.map(({ lng }) => lng);
    const height = (radiusMiles * METERS_PER_MILE) / METERS_PER_DEGREE;
    const north = Math.max(...lats) + height;
    const south = Math.min(...lats) - height;
    const width = height / Math.cos((north * Math.PI) / 180);
    const [west, east] = [Math.min(...lngs) - width, Math.max(...lngs) + width];
    return closeRing([
        [west, south],
        [east, south],
        [east, north],
        [west, north],
    ]);
}

export function planSuggestion(
    catalog: Catalog,
    state: SetupState,
    form: SuggestForm,
    hours?: SuggestHours,
): SuggestPlan {
    const { draft } = state;
    const problem = (text: string, field?: SuggestField): SuggestPlan => ({
        ok: false,
        text,
        field,
    });
    const planning = form.mode === "fromStart";
    const method = planning ? "fixed" : form.start;
    const spaced = method === "spaced";
    const errors = fieldErrors(catalog, draft);
    const setupError = spaced
        ? (errors.date ?? errors.radiusMiles)
        : Object.values(errors)[0];
    if (setupError) return problem(setupError);

    const [min, max] = SIZE_GUIDANCE[draft.size].stops;
    const limit = /^\s*\d+\s*$/.test(form.limit) ? Number(form.limit) : 0;
    if (limit < min || limit > max)
        return problem(
            `Enter a stop limit from ${min} to ${max} for ${SIZE_LABEL[draft.size]}.`,
            "limit",
        );
    if (!spaced && hours && !validHours(hours))
        return problem("Choose a start time and a later end time.", "time");

    const { date, boundary, hidingMinutes, radiusMiles } = previewSetup(
        catalog,
        state,
    );
    const day = serviceDay(catalog, date);
    let start: Start = { kind: "varied" };
    if (method === "fixed") {
        const stop = day.stops.find((stop) => stop.id === form.startId);
        if (!stop) return problem("Choose where hiders start.", "start");
        const departureMinutes = hours
            ? hours.startMinute
            : parseTime(form.time);
        if (departureMinutes === null)
            return problem("Enter the time hiders leave.", "time");
        start = { kind: "fixed", stop, departureMinutes };
    }

    const inside = planning ? "" : " inside the border";
    const pool = (
        planning ? day.stops : stopsInside(day.stops, boundary)
    ).filter(
        (stop) =>
            !draft.excludedStopIds.has(stop.id) &&
            (!form.chosenRoutesOnly ||
                stop.alightRouteIds.some((id) => draft.routeIds.has(id))),
    );
    if (!pool.length)
        return problem(
            form.chosenRoutesOnly
                ? `Your selected routes have no stops to suggest${inside}.`
                : `No RTD stops to suggest${inside} on this date.`,
        );
    const added = draft.suggested?.addedIds;
    const candidates = pool.filter((stop) => !added?.has(stop.id));
    const retained = pool.filter((stop) => added?.has(stop.id));
    const kept = retained.length;
    if (!candidates.length)
        return problem(
            "You already added every available stop. Keep this list or change the routes or border.",
        );
    if (kept >= max)
        return problem(
            `You added ${kept} stops yourself. Exclude some in Stops to make room for suggestions.`,
        );
    if (kept >= limit)
        return problem(
            `You added ${kept} stops yourself. Raise the limit or exclude some.`,
            "limit",
        );
    const routeIds = form.chosenRoutesOnly
        ? []
        : (spaced || hours ? catalog : day).routes.map((route) => route.id);
    if (spaced)
        return {
            ok: true,
            method: "spaced",
            input: { candidates, retained, slots: limit - kept, radiusMiles },
            routeIds,
            kept,
        };
    return {
        ok: true,
        method: "travel",
        request: {
            catalog,
            date,
            input: {
                candidates,
                boundary: planning
                    ? boxAround(candidates, radiusMiles)
                    : boundary,
                radiusMiles,
                hidingMinutes,
                limit: planning ? limit : limit - kept,
                start,
                ...(hours && { hours }),
            },
            ...(planning && {
                outline: { size: draft.size, added: retained },
            }),
        },
        routeIds,
        kept,
    };
}

/**
 * Plans the search for one date of a game with several. `template` keeps every
 * line the host chose and only the stops they excluded by hand.
 */
export function planDaySuggestion(
    catalog: Catalog,
    template: Setup,
    { date, startMinute, endMinute }: SuggestHours & { date: string },
    settings: SuggestionSettings,
): ({ ok: true } & SuggestSearch) | { ok: false; text: string } {
    const { size, startStopId } = template;
    const plan = planSuggestion(
        catalog,
        {
            draft: {
                size,
                date,
                hidingMinutes: String(template.hidingMinutes),
                radiusMiles: String(template.radiusMiles),
                border: borderFromRing(template.boundary),
                routeIds: new Set(template.routeIds),
                excludedStopIds: new Set(template.excludedStopIds),
                startStopId,
                suggested: null,
            },
            lastValidDate: date,
            replaced: null,
        },
        {
            ...suggestForm(size),
            limit: String(settings.limit),
            start: settings.start,
            startId: startStopId ?? null,
            chosenRoutesOnly: settings.chosenRoutesOnly,
        },
        { startMinute, endMinute },
    );
    if (plan.ok) return plan;
    if (plan.field !== "start" || !startStopId)
        return { ok: false, text: plan.text };
    const start = catalog.stops.find((stop) => stop.id === startStopId);
    return {
        ok: false,
        text: `${start?.name ?? "The start"} has no service on ${formatDate(date)}. Choose another start.`,
    };
}

function readBorder(
    { ring, corners }: PostedBorder,
    roads: readonly Road[],
): EditableBorder {
    return {
        ring,
        corners: corners.map((corner) => ({
            at: corner.at,
            roads: corner.roads.map((snap) => ({
                ...snap,
                road: roads[snap.road],
            })),
        })),
    };
}

export async function findStops(
    request: SuggestRequest,
    signal: AbortSignal,
): Promise<Found> {
    signal.throwIfAborted();
    const roads = request.outline
        ? await loadSnapRoads("roads").catch(() => [])
        : [];
    signal.throwIfAborted();
    const worker = new Worker(new URL("./suggest-worker.ts", import.meta.url), {
        type: "module",
    });
    let timeout: number | undefined;
    try {
        const { proposal, ...found } = await new Promise<Found<PostedBorder>>(
            (resolve, reject) => {
                timeout = window.setTimeout(
                    () => reject(new Error("Timetable timeout")),
                    30_000,
                );
                signal.addEventListener("abort", reject, { once: true });
                worker.onerror = worker.onmessageerror = reject;
                worker.onmessage = ({ data }: MessageEvent<SuggestReply>) =>
                    data === "unavailable"
                        ? reject(new Error(data))
                        : resolve(data);
                const message: SuggestMessage = { ...request, roads };
                worker.postMessage(message);
            },
        );
        return {
            ...found,
            ...(proposal && {
                proposal: {
                    ...proposal,
                    border: readBorder(proposal.border, roads),
                },
            }),
        };
    } finally {
        window.clearTimeout(timeout);
        worker.terminate();
    }
}
