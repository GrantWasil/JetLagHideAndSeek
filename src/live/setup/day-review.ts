import type { Board, Issue, Setup } from "@/live/board";
import {
    byDate,
    createDayBoard,
    type DayInput,
    MAX_PICKED_STOPS,
    type PlayDay,
    type SuggestionSettings,
} from "@/live/plan";
import { formatCount, formatDate } from "@/live/setup/draft";
import { spacedStops } from "@/live/setup/spacing";
import type { Suggestion } from "@/live/setup/suggest";
import { findStops, planDaySuggestion } from "@/live/setup/suggest-request";
import type { SuggestRequest } from "@/live/setup/suggest-worker";
import { type Catalog, dateProblem, serviceDay } from "@/live/transit";

export interface ReviewGame {
    catalog: Catalog;
    template: Setup;
    days: PlayDay[];
    suggestion?: SuggestionSettings;
    firstStopIds?: string[];
}

interface ReadyDay {
    status: "ready";
    input: DayInput;
    board: Board;
}

export type DayStage =
    | { status: "searching"; request: SuggestRequest }
    | { status: "unavailable"; request: SuggestRequest }
    | { status: "blocked"; text: string }
    | ReadyDay;

/** Every day before `at` was accepted. Only the day at `at` can be searching. */
export interface ReviewState {
    days: readonly PlayDay[];
    at: number;
    stage: DayStage;
    ready: ReadonlyMap<string, ReadyDay>;
}

export type ReviewAction =
    | { type: "found"; request: SuggestRequest; suggestion: Suggestion | null }
    | { type: "retry" }
    | { type: "next" }
    | { type: "back" };

const blocked = (text: string): DayStage => ({ status: "blocked", text });

function dateIssue(
    { catalog, template, suggestion }: ReviewGame,
    date: string,
) {
    if (dateProblem(catalog, date))
        return `The RTD schedule here covers ${formatDate(catalog.validFrom)} to ${formatDate(catalog.validTo)}. Choose a date in that range.`;
    if (
        (!suggestion || suggestion.chosenRoutesOnly) &&
        !template.routeIds.some((id) => catalog.routeById.has(id))
    )
        return "None of your chosen lines are in the RTD schedule. Create a new game with different lines.";
    const { startStopId } = template;
    if (!startStopId) return null;
    const running = serviceDay(catalog, date).stops;
    if (running.some((stop) => stop.id === startStopId)) return null;
    const start = catalog.stops.find((stop) => stop.id === startStopId);
    if (!start)
        return "Your meeting stop is no longer in the RTD schedule. Create a new game with another meeting stop.";
    return `${start.name} has no service on ${formatDate(date)}. Choose another date.`;
}

function boardIssue(issues: Issue[], date: string): string {
    if (issues.some((issue) => issue.code === "emptyGame"))
        return `No stops are in the game on ${formatDate(date)}. Choose another date.`;
    const missing = issues.filter((issue) => issue.path === "stopIds").length;
    if (missing > 0)
        return `${formatCount(missing)} of the chosen stops can’t be used on ${formatDate(date)}. Go back and suggest stops again.`;
    return "This setup no longer matches the RTD schedule. Reload the page and try again.";
}

function showStops(
    { catalog, template, suggestion }: ReviewGame,
    day: PlayDay,
    stopIds?: string[],
): DayStage {
    if (stopIds && stopIds.length > MAX_PICKED_STOPS)
        return blocked(
            `You chose ${formatCount(stopIds.length)} stops. A day can have up to ${formatCount(MAX_PICKED_STOPS)}. Go back and exclude some.`,
        );
    const input = { ...day, ...(stopIds && { stopIds }) };
    const result = createDayBoard(catalog, template, input, suggestion);
    return result.ok
        ? { status: "ready", input, board: result.board }
        : blocked(boardIssue(result.issues, day.date));
}

function prepare(game: ReviewGame, day: PlayDay): DayStage {
    const { catalog, template, days, suggestion, firstStopIds } = game;
    const problem = dateIssue(game, day.date);
    if (problem) return blocked(problem);
    if (firstStopIds && day.date === days[0].date)
        return showStops(game, day, firstStopIds);
    if (!suggestion) return showStops(game, day);
    const plan = planDaySuggestion(catalog, template, day, suggestion);
    if (!plan.ok) return blocked(plan.text);
    return plan.method === "spaced"
        ? showStops(game, day, spacedStops(plan.input))
        : { status: "searching", request: plan.request };
}

function show(
    { days, at, ready }: Omit<ReviewState, "stage">,
    stage: DayStage,
): ReviewState {
    if (stage.status !== "ready") return { days, at, ready, stage };
    const finished = new Map(ready).set(stage.input.date, stage);
    return { days, at, ready: finished, stage };
}

function open(
    game: ReviewGame,
    { days, ready }: Pick<ReviewState, "days" | "ready">,
    at: number,
): ReviewState {
    const day = days[at];
    return show({ days, at, ready }, ready.get(day.date) ?? prepare(game, day));
}

export function startReview(game: ReviewGame): ReviewState {
    const days = game.days
        .map(({ date, startMinute, endMinute }) => ({
            date,
            startMinute,
            endMinute,
        }))
        .sort(byDate);
    const first = open(game, { days, ready: new Map() }, 0);
    const chosenBefore =
        game.firstStopIds !== undefined && days[0].date === game.days[0].date;
    return chosenBefore && first.stage.status === "ready" && days.length > 1
        ? open(game, first, 1)
        : first;
}

export function reviewDays(
    game: ReviewGame,
    state: ReviewState,
    action: ReviewAction,
): ReviewState {
    const { days, at, stage } = state;
    switch (action.type) {
        case "found": {
            if (
                stage.status !== "searching" ||
                stage.request !== action.request
            )
                return state;
            const { suggestion } = action;
            if (!suggestion)
                return { ...state, stage: { ...stage, status: "unavailable" } };
            return show(
                state,
                suggestion.ids.length > 0
                    ? showStops(game, days[at], suggestion.ids)
                    : blocked(
                          `No stop can be reached within ${game.template.hidingMinutes} min during these hours. Choose other hours or another date.`,
                      ),
            );
        }
        case "retry":
            return stage.status === "unavailable"
                ? { ...state, stage: { ...stage, status: "searching" } }
                : state;
        case "next":
            return stage.status === "ready" && at < days.length - 1
                ? open(game, state, at + 1)
                : state;
        case "back":
            return at > 0 ? open(game, state, at - 1) : state;
    }
}

/** Every day's input once the last day is ready to accept, or null. */
export function approvedDays({
    days,
    at,
    stage,
    ready,
}: ReviewState): DayInput[] | null {
    if (at < days.length - 1 || stage.status !== "ready") return null;
    const inputs = days.flatMap((day) => ready.get(day.date)?.input ?? []);
    return inputs.length === days.length ? inputs : null;
}

/** Returns a cancel function. After a cancel, `onDone` never runs. */
export function searchDay(
    request: SuggestRequest,
    onDone: (suggestion: Suggestion | null) => void,
): () => void {
    const controller = new AbortController();
    void findStops(request, controller.signal)
        .catch(() => null)
        .then((suggestion) => {
            if (!controller.signal.aborted) onDone(suggestion);
        });
    return () => controller.abort();
}
