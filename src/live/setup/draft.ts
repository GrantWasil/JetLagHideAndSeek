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
import { type Catalog, dateProblem, type DayStop } from "@/live/transit";

/** What the organizer is typing: numbers stay text until they parse. */
export interface Draft {
    size: Size;
    date: string;
    hidingMinutes: string;
    radiusMiles: string;
    boundary: Ring;
    routeIds: ReadonlySet<string>;
    excludedStopIds: ReadonlySet<string>;
}

export type Custom = "border" | "routes" | "exclusions" | "timing";
export type Field = "date" | "hidingMinutes" | "radiusMiles";
export type FieldErrors = Partial<Record<Field, string>>;

export interface SetupState {
    draft: Draft;
    /** The last date the schedule covers, so the map stays useful while the date field is wrong. */
    serviceDate: string;
    /** What the last size change replaced, until the next edit. */
    replaced: { draft: Draft; lost: Custom[] } | null;
}

export type SetupAction =
    | { type: "size"; size: Size }
    | { type: "date"; date: string }
    | { type: "hidingMinutes"; value: string }
    | { type: "radiusMiles"; value: string }
    | { type: "boundary"; ring: Ring }
    | { type: "routes"; ids: readonly string[]; on: boolean }
    | { type: "noRoutes" }
    | { type: "stops"; ids: readonly string[]; excluded: boolean }
    | { type: "undoSize" };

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
        boundary: setup.boundary,
        routeIds: new Set(setup.routeIds),
        excludedStopIds: new Set(setup.excludedStopIds),
    };
}

export function initialSetup(
    catalog: Catalog,
    today: string,
    size: Size = "medium",
): SetupState {
    const serviceDate = inSchedule(catalog, today);
    return {
        draft: fromSetup(starterSetup(catalog, size, serviceDate), today),
        serviceDate,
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

/** The setup the map previews: always complete, using the last good date and defaults for unparsed numbers. */
export function previewSetup(
    catalog: Catalog,
    { draft, serviceDate }: SetupState,
    boundary: Ring = draft.boundary,
): Setup {
    return {
        feedVersion: catalog.feedVersion,
        size: draft.size,
        date: serviceDate,
        boundary,
        routeIds: catalog.routes
            .filter((route) => draft.routeIds.has(route.id))
            .map((route) => route.id),
        excludedStopIds: [...draft.excludedStopIds].sort(),
        hidingMinutes:
            parseMinutes(draft.hidingMinutes) ??
            DEFAULT_HIDING_MINUTES[draft.size],
        radiusMiles: parseRadius(draft.radiusMiles) ?? DEFAULT_RADIUS_MILES,
    };
}

/** The setup to create, or null while a field is wrong. */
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

/** What a size change would replace. */
export function customized(catalog: Catalog, state: SetupState): Custom[] {
    const { draft } = state;
    const starter = starterSetup(catalog, draft.size, state.serviceDate);
    const lost: Custom[] = [];
    if (!sameRing(draft.boundary, starter.boundary)) lost.push("border");
    if (!sameSet(draft.routeIds, starter.routeIds)) lost.push("routes");
    if (draft.excludedStopIds.size > 0) lost.push("exclusions");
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
                state.serviceDate,
            );
            return {
                ...state,
                draft: fromSetup(starter, draft.date),
                replaced: lost.length > 0 ? { draft, lost } : null,
            };
        }
        case "date":
            return {
                ...edit({ date: action.date }),
                serviceDate: dateProblem(catalog, action.date)
                    ? state.serviceDate
                    : action.date,
            };
        case "hidingMinutes":
            return edit({ hidingMinutes: action.value });
        case "radiusMiles":
            return edit({ radiusMiles: action.value });
        case "boundary":
            return edit({ boundary: action.ring });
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
            });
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

/** Stops inside the border where each route lets riders off. */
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
