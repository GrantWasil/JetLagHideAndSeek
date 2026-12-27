import { type Coordinate, distanceMiles } from "@/live/analysis";
import type { BoardRoute, BoardStop } from "@/live/board";
import type { Direction } from "@/live/transit";

export type RouteIndex = ReadonlyMap<string, BoardRoute>;

export const HEADING: Record<Direction, string> = {
    N: "Northbound",
    S: "Southbound",
    E: "Eastbound",
    W: "Westbound",
    NE: "Northeast-bound",
    NW: "Northwest-bound",
    SE: "Southeast-bound",
    SW: "Southwest-bound",
};

export function routeLabel(route: BoardRoute): string {
    return route.mode === "rail" ? `${route.code} Line` : `Route ${route.code}`;
}

export function routeCodes(stop: BoardStop, routes: RouteIndex): string[] {
    return stop.routeIds.map((id) => routes.get(id)?.code ?? id);
}

export function stopMeta(stop: BoardStop, routes: RouteIndex): string {
    const codes = routeCodes(stop, routes);
    const listed =
        codes.length > 6
            ? `${codes.slice(0, 6).join(", ")} +${codes.length - 6}`
            : codes.join(", ");
    return [
        stop.mode === "rail" ? "Rail" : "Bus",
        listed,
        stop.direction ? HEADING[stop.direction] : "",
        `Stop ${stop.id}`,
    ]
        .filter(Boolean)
        .join(" · ");
}

function routeMatches(query: string, routes: RouteIndex): Set<string> {
    const plain = query
        .replace(/^route\s+/, "")
        .replace(/\s+line$/, "")
        .trim();
    const ids = new Set<string>();
    for (const route of routes.values()) {
        if (route.code.toLowerCase() === plain) ids.add(route.id);
    }
    return ids;
}

export function searchStops(
    stops: readonly BoardStop[],
    routes: RouteIndex,
    query: string,
    limit = 30,
): BoardStop[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const served = routeMatches(needle, routes);
    const byName = needle.length >= 2;
    const first: BoardStop[] = [];
    const rest: BoardStop[] = [];
    for (const stop of stops) {
        const name = stop.name.toLowerCase();
        if (
            served.size > 0 &&
            stop.routeIds.some((routeId) => served.has(routeId))
        ) {
            first.push(stop);
        } else if (byName && name.startsWith(needle)) {
            first.push(stop);
        } else if (byName && name.includes(needle)) {
            rest.push(stop);
        }
        if (first.length >= limit) break;
    }
    return [...first, ...rest].slice(0, limit);
}

export function nearestStop(
    stops: readonly BoardStop[],
    point: Coordinate,
): BoardStop | undefined {
    let best: { stop: BoardStop; miles: number } | undefined;
    for (const stop of stops) {
        const miles = distanceMiles(point, stop);
        if (!best || miles < best.miles) best = { stop, miles };
    }
    return best?.stop;
}

export function stopsByDistance(
    stops: readonly BoardStop[],
    point: Coordinate,
    limit = 30,
): { stop: BoardStop; miles: number }[] {
    return stops
        .map((stop) => ({ stop, miles: distanceMiles(point, stop) }))
        .sort((a, b) => a.miles - b.miles)
        .slice(0, limit);
}

const NEAR_SAME_MILES = 0.05;
const NEAR_LABEL_MILES = 1.5;

export function placeName(
    stops: readonly BoardStop[],
    point: Coordinate,
): string {
    const stop = nearestStop(stops, point);
    if (!stop) return "the pin";
    const miles = distanceMiles(point, stop);
    if (miles <= NEAR_SAME_MILES) return stop.name;
    return miles <= NEAR_LABEL_MILES ? `the pin near ${stop.name}` : "the pin";
}

const milesFormat = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 2,
});

export function formatMiles(miles: number): string {
    return `${milesFormat.format(miles)} mi`;
}

/** Keeps every digit, because half of a quarter-mile zone is 0.125 mi. */
export function formatRadius(miles: number): string {
    return `${Number(miles.toFixed(4))} mi`;
}

const countFormat = new Intl.NumberFormat("en-US");

export function formatCount(count: number): string {
    return countFormat.format(count);
}
