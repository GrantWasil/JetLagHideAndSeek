import {
    DEFAULT_HIDING_MINUTES,
    DEFAULT_RADIUS_MILES,
    HIDING_MINUTES,
    MAX_RADIUS_MILES,
    previewBoard,
    type Ring,
    ringContains,
    type Setup,
    type Size,
    starterSetup,
} from "@/live/board";
import { borderFromRing, type EditableBorder } from "@/live/setup/border";
import { type Catalog, dateProblem, type DayStop } from "@/live/transit";

export interface Draft {
    size: Size;
    date: string;
    hidingMinutes: string;
    radiusMiles: string;
    border: EditableBorder;
    routeIds: ReadonlySet<string>;
    excludedStopIds: ReadonlySet<string>;
    startStopId?: string;
    suggested: Suggested | null;
}

export interface Suggested {
    stopIds: ReadonlySet<string>;
    addedIds: ReadonlySet<string>;
    madeFor: Record<Basis, string>;
    before: Pick<
        Draft,
        "border" | "routeIds" | "excludedStopIds" | "startStopId"
    >;
}

const BASES = [
    "game date",
    "hiding time",
    "zone radius",
    "border",
    "routes",
    "start",
] as const;
export type Basis = (typeof BASES)[number];

export type Custom =
    | "border"
    | "routes"
    | "exclusions"
    | "suggestion"
    | "timing";
export type Field = "date" | "hidingMinutes" | "radiusMiles";
export type FieldErrors = Partial<Record<Field, string>>;

export interface SetupState {
    draft: Draft;
    lastValidDate: string;
    replaced: { draft: Draft; lost: Custom[] } | null;
}

export type SetupAction =
    | { type: "size"; size: Size }
    | { type: "date"; date: string }
    | { type: "hidingMinutes"; value: string }
    | { type: "radiusMiles"; value: string }
    | { type: "boundary"; border: EditableBorder }
    | { type: "routes"; ids: readonly string[]; on: boolean }
    | { type: "noRoutes" }
    | { type: "stops"; ids: readonly string[]; excluded: boolean }
    | { type: "start"; id: string | null }
    | SuggestAction
    | { type: "undoSuggestion" }
    | { type: "undoSize" };

export interface SuggestAction {
    type: "suggest";
    stopIds: readonly string[];
    routeIds: readonly string[];
    startStopId?: string;
    border?: EditableBorder;
}

export function denverToday(timeZone: string, now = new Date()): string {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(now);
    const part = (type: string) =>
        parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
}

export const SIZE_LABEL: Record<Size, string> = {
    small: "Small",
    medium: "Medium",
};

const countFormat = new Intl.NumberFormat("en-US");
const areaFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export function formatCount(count: number): string {
    return countFormat.format(count);
}

export function formatArea(sqMi: number): string {
    return areaFormat.format(sqMi);
}

export function formatDate(date: string, weekday = false): string {
    return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
        timeZone: "UTC",
        ...(weekday ? { weekday: "long" } : {}),
        month: "short",
        day: "numeric",
        year: "numeric",
    });
}

function inSchedule(catalog: Catalog, date: string): string {
    if (!dateProblem(catalog, date)) return date;
    return date > catalog.validTo ? catalog.validTo : catalog.validFrom;
}

function fromSetup(setup: Setup, date: string): Draft {
    return {
        size: setup.size,
        date,
        hidingMinutes: String(setup.hidingMinutes),
        radiusMiles: String(setup.radiusMiles),
        border: borderFromRing(setup.boundary),
        routeIds: new Set(setup.routeIds),
        excludedStopIds: new Set(setup.excludedStopIds),
        suggested: null,
    };
}

export function initialSetup(
    catalog: Catalog,
    today: string,
    size: Size = "medium",
): SetupState {
    const lastValidDate = inSchedule(catalog, today);
    return {
        draft: fromSetup(starterSetup(catalog, size, lastValidDate), today),
        lastValidDate,
        replaced: null,
    };
}

export function parseMinutes(text: string): number | null {
    if (!/^\s*\d{1,3}\s*$/.test(text)) return null;
    const minutes = Number(text);
    return minutes >= HIDING_MINUTES.min && minutes <= HIDING_MINUTES.max
        ? minutes
        : null;
}

export function parseRadius(text: string): number | null {
    if (!/^\s*(\d+(\.\d*)?|\.\d+)\s*$/.test(text)) return null;
    const miles = Number(text);
    return miles > 0 && miles <= MAX_RADIUS_MILES ? miles : null;
}

export function fieldErrors(catalog: Catalog, draft: Draft): FieldErrors {
    const errors: FieldErrors = {};
    const problem = dateProblem(catalog, draft.date);
    if (!draft.date) errors.date = "Choose the game date.";
    else if (problem === "invalidDate") errors.date = "Enter a real date.";
    else if (problem === "dateOutsideFeed") {
        errors.date = `The RTD schedule here covers ${formatDate(catalog.validFrom)} to ${formatDate(catalog.validTo)}. Choose a date in that range.`;
    }
    if (parseMinutes(draft.hidingMinutes) === null) {
        errors.hidingMinutes = `Enter whole minutes from ${HIDING_MINUTES.min} to ${HIDING_MINUTES.max}.`;
    }
    if (parseRadius(draft.radiusMiles) === null) {
        errors.radiusMiles = `Enter miles above 0 and up to ${MAX_RADIUS_MILES}.`;
    }
    return errors;
}

export function previewSetup(
    catalog: Catalog,
    { draft, lastValidDate }: SetupState,
    boundary: Ring = draft.border.ring,
): Setup {
    const setup: Setup = {
        feedVersion: catalog.feedVersion,
        size: draft.size,
        date: lastValidDate,
        boundary,
        routeIds: catalog.routes
            .filter((route) => draft.routeIds.has(route.id))
            .map((route) => route.id),
        excludedStopIds: [...draft.excludedStopIds].sort(),
        hidingMinutes:
            parseMinutes(draft.hidingMinutes) ??
            DEFAULT_HIDING_MINUTES[draft.size],
        radiusMiles: parseRadius(draft.radiusMiles) ?? DEFAULT_RADIUS_MILES,
        ...(draft.startStopId && { startStopId: draft.startStopId }),
    };
    const { suggested } = draft;
    if (!suggested) return setup;
    const filtered = previewBoard(catalog, setup)
        .stops.map((stop) => stop.id)
        .filter(
            (id) => !suggested.stopIds.has(id) && !suggested.addedIds.has(id),
        );
    return {
        ...setup,
        excludedStopIds: [...setup.excludedStopIds, ...filtered].sort(),
    };
}

function suggestionBasis({
    draft,
    lastValidDate,
}: SetupState): Record<Basis, string> {
    return {
        "game date": lastValidDate,
        "hiding time": String(parseMinutes(draft.hidingMinutes)),
        "zone radius": String(parseRadius(draft.radiusMiles)),
        border: draft.border.ring.join(),
        routes: [...draft.routeIds].sort().join(),
        start: draft.startStopId ?? "",
    };
}

export function suggestionChanges(state: SetupState): Basis[] {
    const { suggested } = state.draft;
    if (!suggested) return [];
    const now = suggestionBasis(state);
    return BASES.filter((basis) => now[basis] !== suggested.madeFor[basis]);
}

export function finalSetup(
    catalog: Catalog,
    state: SetupState,
    preview = previewBoard(catalog, previewSetup(catalog, state)),
): Setup | null {
    return Object.keys(fieldErrors(catalog, state.draft)).length > 0 ||
        preview.issues.length
        ? null
        : preview.setup;
}

export function sameRing(a: Ring, b: Ring): boolean {
    return (
        a.length === b.length &&
        a.every((point, i) => point[0] === b[i][0] && point[1] === b[i][1])
    );
}

function sameSet(a: ReadonlySet<string>, b: readonly string[]): boolean {
    return a.size === b.length && b.every((value) => a.has(value));
}

export function customized(catalog: Catalog, state: SetupState): Custom[] {
    const { draft } = state;
    const starter = starterSetup(catalog, draft.size, state.lastValidDate);
    const lost: Custom[] = [];
    if (!sameRing(draft.border.ring, starter.boundary)) lost.push("border");
    if (!sameSet(draft.routeIds, starter.routeIds)) lost.push("routes");
    if (draft.excludedStopIds.size > 0) lost.push("exclusions");
    if (draft.suggested) lost.push("suggestion");
    if (
        parseMinutes(draft.hidingMinutes) !== starter.hidingMinutes ||
        parseRadius(draft.radiusMiles) !== starter.radiusMiles
    ) {
        lost.push("timing");
    }
    return lost;
}

function toggle(
    set: ReadonlySet<string>,
    ids: readonly string[],
    on: boolean,
): Set<string> {
    const next = new Set(set);
    for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
    }
    return next;
}

export function reduceSetup(
    catalog: Catalog,
    state: SetupState,
    action: SetupAction,
): SetupState {
    const { draft } = state;
    const edit = (change: Partial<Draft>): SetupState => ({
        ...state,
        draft: { ...draft, ...change },
        replaced: null,
    });
    switch (action.type) {
        case "size": {
            if (action.size === draft.size) return state;
            const lost = customized(catalog, state);
            const starter = starterSetup(
                catalog,
                action.size,
                state.lastValidDate,
            );
            return {
                ...state,
                draft: {
                    ...fromSetup(starter, draft.date),
                    startStopId: draft.startStopId,
                },
                replaced: lost.length > 0 ? { draft, lost } : null,
            };
        }
        case "date":
            return {
                ...edit({ date: action.date }),
                lastValidDate: dateProblem(catalog, action.date)
                    ? state.lastValidDate
                    : action.date,
            };
        case "hidingMinutes":
            return edit({ hidingMinutes: action.value });
        case "radiusMiles":
            return edit({ radiusMiles: action.value });
        case "boundary": {
            const { border } = action;
            const { suggested } = draft;
            if (sameRing(border.ring, draft.border.ring))
                return edit({ border });
            return edit({
                border,
                suggested: suggested && {
                    ...suggested,
                    before: { ...suggested.before, border },
                },
            });
        }
        case "routes":
            return edit({
                routeIds: toggle(draft.routeIds, action.ids, action.on),
            });
        case "noRoutes":
            return edit({ routeIds: new Set() });
        case "stops":
            return edit({
                excludedStopIds: toggle(
                    draft.excludedStopIds,
                    action.ids,
                    action.excluded,
                ),
                suggested: draft.suggested && {
                    ...draft.suggested,
                    addedIds: toggle(
                        draft.suggested.addedIds,
                        action.ids,
                        !action.excluded,
                    ),
                },
            });
        case "start": {
            const startStopId = action.id ?? undefined;
            const { suggested } = draft;
            return edit({
                startStopId,
                suggested: suggested && {
                    ...suggested,
                    before: { ...suggested.before, startStopId },
                },
            });
        }
        case "suggest": {
            const routeIds = toggle(draft.routeIds, action.routeIds, true);
            const { startStopId = draft.startStopId, border = draft.border } =
                action;
            return edit({
                border,
                routeIds,
                startStopId,
                suggested: {
                    stopIds: new Set(action.stopIds),
                    addedIds: draft.suggested?.addedIds ?? new Set(),
                    madeFor: suggestionBasis({
                        ...state,
                        draft: { ...draft, border, routeIds, startStopId },
                    }),
                    before: draft.suggested?.before ?? {
                        border: draft.border,
                        routeIds: draft.routeIds,
                        excludedStopIds: draft.excludedStopIds,
                        startStopId: draft.startStopId,
                    },
                },
            });
        }
        case "undoSuggestion":
            return draft.suggested
                ? edit({ ...draft.suggested.before, suggested: null })
                : state;
        case "undoSize":
            return state.replaced
                ? { ...state, draft: state.replaced.draft, replaced: null }
                : state;
    }
}

export function stopsInside(stops: readonly DayStop[], ring: Ring): DayStop[] {
    const lngs = ring.map((point) => point[0]);
    const lats = ring.map((point) => point[1]);
    const [west, east] = [Math.min(...lngs), Math.max(...lngs)];
    const [south, north] = [Math.min(...lats), Math.max(...lats)];
    return stops.filter(
        (stop) =>
            stop.lng >= west &&
            stop.lng <= east &&
            stop.lat >= south &&
            stop.lat <= north &&
            ringContains(ring, [stop.lng, stop.lat]),
    );
}

export function countByRoute(stops: readonly DayStop[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const stop of stops) {
        for (const routeId of stop.alightRouteIds) {
            counts.set(routeId, (counts.get(routeId) ?? 0) + 1);
        }
    }
    return counts;
}

export function searchStops<T extends { name: string }>(
    stops: readonly T[],
    query: string,
    limit = 40,
): T[] {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2) return [];
    const starts: T[] = [];
    const contains: T[] = [];
    for (const stop of stops) {
        const name = stop.name.toLowerCase();
        if (name.startsWith(needle)) starts.push(stop);
        else if (name.includes(needle)) contains.push(stop);
        if (starts.length >= limit) break;
    }
    return [...starts, ...contains].slice(0, limit);
}
