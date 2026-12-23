import { ringContains } from "@/live/board";
import type { TransitLine } from "@/live/lines";
import type { PlayDay } from "@/live/plan";
import type { LineService, ServiceBoundary } from "@/live/setup/service";
import { frequencyBands } from "@/live/setup/service-map";
import {
    type Catalog,
    peekServiceDay,
    type TransitRoute,
    type TransitStop,
} from "@/live/transit";

type StopPlace = Pick<TransitStop, "id" | "name" | "lat" | "lng" | "direction">;

export type HeatStop = StopPlace & {
    route: TransitRoute;
    count: number;
    perHour: number;
};

function dropOffStopsWithoutPickups(
    catalog: Catalog,
    date: string,
    boundary: ServiceBoundary,
    pickups: ReadonlyMap<string, unknown>,
): HeatStop[] {
    const stops: HeatStop[] = [];
    for (const place of peekServiceDay(catalog, date).stops) {
        const { id, name, lat, lng, direction, alightRouteIds } = place;
        if (
            pickups.has(id) ||
            (boundary !== "all-stops" && !ringContains(boundary, [lng, lat]))
        )
            continue;
        const route = catalog.routeById.get(alightRouteIds[0]);
        if (route)
            stops.push({
                id,
                name,
                lat,
                lng,
                direction,
                route,
                count: 0,
                perHour: 0,
            });
    }
    return stops;
}

export function heatStops(
    lines: readonly LineService[],
    catalog: Catalog,
    {
        date,
        startMinute,
        endMinute,
        boundary,
    }: PlayDay & { boundary: ServiceBoundary },
    shapes: Iterable<TransitLine> = [],
): HeatStop[] {
    const { stops, routeById } = catalog;
    const places = new Map<string, StopPlace>(
        stops.map((stop) => [stop.id, stop]),
    );
    for (const line of shapes) {
        for (const stop of line.stops) {
            if (!places.has(stop.id)) places.set(stop.id, stop);
        }
    }
    const best = new Map<string, { stop: HeatStop; longestMinutes: number }>();
    for (const { routeId, points } of lines) {
        const route = routeById.get(routeId);
        if (!route) continue;
        for (const { stopId, count, longestMinutes } of points) {
            const place = places.get(stopId);
            if (!place) continue;
            const other = best.get(stopId);
            const better =
                !other ||
                count > other.stop.count ||
                (count === other.stop.count &&
                    longestMinutes < other.longestMinutes);
            if (!better) continue;
            const { id, name, lat, lng, direction } = place;
            const perHour = (count * 60) / (endMinute - startMinute);
            best.set(stopId, {
                stop: { id, name, lat, lng, direction, route, count, perHour },
                longestMinutes,
            });
        }
    }
    const picks = [...best.values()].map(({ stop }) => stop);
    const missing = dropOffStopsWithoutPickups(catalog, date, boundary, best);
    const { compare } = new Intl.Collator("en", { numeric: true });
    return [...picks, ...missing].sort(
        (a, b) => b.count - a.count || compare(a.name, b.name),
    );
}

const [every10, every15, every30, over30, rare, noTrips] = frequencyBands;

type Pickups = Pick<HeatStop, "count" | "perHour">;

const scale = [
    { label: "No pickups", color: noTrips.color },
    { label: "1 pickup", color: rare.color },
    { label: "Under 2 an hour", color: over30.color },
    { label: "2 to 4 an hour", color: every30.color },
    { label: "4 to 6 an hour", color: every15.color },
    { label: "6 or more an hour", color: every10.color },
] as const;

export function heatLevel({ count, perHour }: Pickups): number {
    if (count < 2) return count;
    if (perHour < 2) return Math.max(2, perHour + 1);
    return Math.min(5, 2 + perHour / 2);
}

type Rgb = [red: number, green: number, blue: number];

const rgb = scale.map(({ color }) =>
    [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)),
);

export function heatColor(level: number): Rgb {
    const below = Math.min(Math.floor(level), scale.length - 2);
    const mix = (channel: number) =>
        rgb[below][channel] +
        (rgb[below + 1][channel] - rgb[below][channel]) * (level - below);
    return [mix(0), mix(1), mix(2)];
}

export type HeatGroup = (typeof scale)[number] & { items: HeatStop[] };

export function stopsByHeat(stops: readonly HeatStop[]): HeatGroup[] {
    return scale
        .map((band, level) => ({
            ...band,
            items: stops.filter(
                (stop) => Math.floor(heatLevel(stop)) === level,
            ),
        }))
        .filter(({ items }) => items.length > 0)
        .reverse();
}

export function formatPickups(count: number): string {
    return count === 0
        ? "No pickups"
        : count === 1
          ? "1 pickup"
          : `${count} pickups`;
}

export function formatRate({ count, perHour }: Pickups): string {
    if (count < 2) return formatPickups(count);
    if (perHour < 1) return "Under 1 an hour";
    return `${Math.floor(perHour * 10) / 10} an hour`;
}
