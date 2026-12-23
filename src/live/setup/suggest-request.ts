import { type Setup, type Size, SIZE_GUIDANCE } from "@/live/board";
import { borderFromRing } from "@/live/setup/border";
import {
    fieldErrors,
    formatDate,
    previewSetup,
    type SetupState,
    SIZE_LABEL,
    stopsInside,
    suggestionChanges,
} from "@/live/setup/draft";
import type { Start, SuggestHours, Suggestion } from "@/live/setup/suggest";
import type { SuggestReply, SuggestRequest } from "@/live/setup/suggest-worker";
import { type Catalog, serviceDay } from "@/live/transit";

export interface SuggestForm {
    size: Size;
    limit: string;
    start: Start["kind"];
    startId: string | null;
    time: string;
    chosenRoutesOnly: boolean;
}

export type SuggestField = "limit" | "start" | "time";

export type SuggestPlan =
    | { ok: true; request: SuggestRequest; routeIds: string[]; kept: number }
    | { ok: false; text: string; field?: SuggestField };

export function suggestForm(size: Size): SuggestForm {
    return {
        size,
        limit: String(SIZE_GUIDANCE[size].stops[1]),
        start: "varied",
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
        start: startStopId ? "fixed" : "varied",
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
    const setupError = Object.values(fieldErrors(catalog, draft))[0];
    if (setupError) return problem(setupError);

    const [min, max] = SIZE_GUIDANCE[draft.size].stops;
    const limit = /^\s*\d+\s*$/.test(form.limit) ? Number(form.limit) : 0;
    if (limit < min || limit > max)
        return problem(
            `Enter a stop limit from ${min} to ${max} for ${SIZE_LABEL[draft.size]}.`,
            "limit",
        );
    if (hours && !validHours(hours))
        return problem("Choose a start time and a later end time.", "time");

    const { date, boundary, hidingMinutes, radiusMiles } = previewSetup(
        catalog,
        state,
    );
    const day = serviceDay(catalog, date);
    let start: Start = { kind: "varied" };
    if (form.start === "fixed") {
        const stop = day.stops.find((stop) => stop.id === form.startId);
        if (!stop) return problem("Choose where hiders start.", "start");
        const departureMinutes = hours
            ? hours.startMinute
            : parseTime(form.time);
        if (departureMinutes === null)
            return problem("Enter the time hiders leave.", "time");
        start = { kind: "fixed", stop, departureMinutes };
    }

    const pool = stopsInside(day.stops, boundary).filter(
        (stop) =>
            !draft.excludedStopIds.has(stop.id) &&
            (!form.chosenRoutesOnly ||
                stop.alightRouteIds.some((id) => draft.routeIds.has(id))),
    );
    if (!pool.length)
        return problem(
            form.chosenRoutesOnly
                ? "Your selected routes have no stops to suggest inside the border."
                : "No RTD stops to suggest inside the border on this date.",
        );
    const added = draft.suggested?.addedIds;
    const candidates = pool.filter((stop) => !added?.has(stop.id));
    const kept = pool.length - candidates.length;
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
    return {
        ok: true,
        request: {
            catalog,
            date,
            input: {
                candidates,
                boundary,
                radiusMiles,
                hidingMinutes,
                limit: limit - kept,
                start,
                ...(hours && { hours }),
            },
        },
        routeIds: form.chosenRoutesOnly
            ? []
            : (hours ? catalog : day).routes.map((route) => route.id),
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
    settings: {
        limit: number;
        start: Start["kind"];
        chosenRoutesOnly: boolean;
    },
): { ok: true; request: SuggestRequest } | { ok: false; text: string } {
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
    if (plan.ok) return { ok: true, request: plan.request };
    if (plan.field !== "start" || !startStopId)
        return { ok: false, text: plan.text };
    const start = catalog.stops.find((stop) => stop.id === startStopId);
    return {
        ok: false,
        text: `${start?.name ?? "The start"} has no service on ${formatDate(date)}. Choose another start.`,
    };
}

export async function findStops(
    request: SuggestRequest,
    signal: AbortSignal,
): Promise<Suggestion> {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./suggest-worker.ts", import.meta.url), {
        type: "module",
    });
    let timeout: number | undefined;
    try {
        return await new Promise<Suggestion>((resolve, reject) => {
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
            worker.postMessage(request);
        });
    } finally {
        window.clearTimeout(timeout);
        worker.terminate();
    }
}
