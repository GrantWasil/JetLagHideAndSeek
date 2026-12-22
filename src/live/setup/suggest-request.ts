import { type Size, SIZE_GUIDANCE } from "@/live/board";
import {
    fieldErrors,
    previewSetup,
    type SetupState,
    SIZE_LABEL,
    stopsInside,
    suggestionChanges,
} from "@/live/setup/draft";
import type { Start, Suggestion } from "@/live/setup/suggest";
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

export function planSuggestion(
    catalog: Catalog,
    state: SetupState,
    form: SuggestForm,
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

    const { date, boundary, hidingMinutes, radiusMiles } = previewSetup(
        catalog,
        state,
    );
    const day = serviceDay(catalog, date);
    let start: Start = { kind: "varied" };
    if (form.start === "fixed") {
        const stop = day.stops.find((stop) => stop.id === form.startId);
        if (!stop) return problem("Choose where hiders start.", "start");
        const departureMinutes = parseTime(form.time);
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
            },
        },
        routeIds: form.chosenRoutesOnly
            ? []
            : day.routes.map((route) => route.id),
        kept,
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
