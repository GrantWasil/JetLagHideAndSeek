import type { Point, Ring } from "@/live/board";
import { clipPath } from "@/live/clip";
import { findLine, type TransitLine } from "@/live/lines";
import {
    type LineService,
    reachAt,
    type ReachProfile,
    type StopService,
} from "@/live/setup/service";
import { type Catalog, dateProblem } from "@/live/transit";

type Path = TransitLine["paths"][number];
type Band = { label: string; color: string };

const DAY_MINUTES = 24 * 60;

function dateBefore(date: string): string {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0, 10);
}

async function linesOn(
    catalog: Catalog,
    date: string,
    lines: readonly LineService[],
): Promise<Map<string, TransitLine>> {
    const { feedVersion } = catalog;
    const found = await Promise.all(
        lines.map(({ routeId }) =>
            findLine({ catalog, feedVersion, date, routeId }),
        ),
    );
    return new Map(
        found.flatMap((line) => (line ? [[line.routeId, line]] : [])),
    );
}

/**
 * Trips from the night before can use a line, branch or stop that the date
 * itself doesn't have. Those lines also get the shapes of the date before.
 * A line without a shape on either date is left out. Rejects when the shapes
 * of either date can't load, are broken or belong to another schedule.
 */
export async function loadServiceLines(
    catalog: Catalog,
    date: string,
    lines: readonly LineService[],
): Promise<Map<string, TransitLine>> {
    const shapes = await linesOn(catalog, date, lines);
    const late = lines.filter(({ routeId, points }) => {
        const known = new Set(shapes.get(routeId)?.stops.map(({ id }) => id));
        return points.some(({ stopId }) => !known.has(stopId));
    });
    const before = dateBefore(date);
    if (late.length === 0 || dateProblem(catalog, before)) return shapes;
    const earlier = await linesOn(catalog, before, late);
    for (const [routeId, { paths, stops }] of earlier) {
        const own = shapes.get(routeId);
        const byId = new Map(
            [...stops, ...(own?.stops ?? [])].map((stop) => [stop.id, stop]),
        );
        shapes.set(routeId, {
            routeId,
            paths: [...new Set([...(own?.paths ?? []), ...paths])],
            stops: [...byId.values()],
        });
    }
    return shapes;
}

export const frequencyBands = [
    { label: "Up to 10 min", color: "#01503f" },
    { label: "Up to 15 min", color: "#007f26" },
    { label: "Up to 30 min", color: "#c18700" },
    { label: "Over 30 min", color: "#db2615" },
    { label: "Rare", color: "#5c0015" },
    { label: "No trips", color: "#727d8c" },
] as const;

export function frequencyBand(service: StopService | LineService): Band {
    const [upTo10, upTo15, upTo30, over30, rare, noTrips] = frequencyBands;
    const { typicalMinutes } = service;
    if (typicalMinutes === null) {
        const stops = "points" in service ? service.points : [service];
        return stops.some(({ count }) => count > 0) ? rare : noTrips;
    }
    if (typicalMinutes <= 10) return upTo10;
    if (typicalMinutes <= 15) return upTo15;
    return typicalMinutes <= 30 ? upTo30 : over30;
}

export const reachBands = [
    { label: "Every", color: "#007f26" },
    { label: "Some", color: "#c18700" },
    { label: "None", color: "#db2615" },
] as const;

/** How many of `total` departures reach each stop. A missing stop has none. */
export type ReachTally = { hits: ReadonlyMap<string, number>; total: number };

/** Counts one departure minute, or with null every minute of the hours. */
export function tallyReach(
    profile: ReachProfile,
    departure: number | null,
): ReachTally {
    if (departure === null)
        return {
            hits: new Map(
                profile.stopIds.map((id, i) => [id, profile.hits[i]]),
            ),
            total: profile.counts.length,
        };
    const { reachedIds } = reachAt(profile, departure);
    return { hits: new Map(reachedIds.map((id) => [id, 1])), total: 1 };
}

export function reachBand(hits: number, total: number): Band {
    const [every, some, none] = reachBands;
    if (hits === 0) return none;
    return hits < total ? some : every;
}

function isLessFrequent(a: StopService, b: StopService): boolean {
    const wait = ({ count, typicalMinutes }: StopService) =>
        typicalMinutes ?? (count > 0 ? DAY_MINUTES : Infinity);
    if (wait(a) !== wait(b)) return wait(a) > wait(b);
    return a.longestMinutes > b.longestMinutes;
}

/** One entry per stop. Where two directions differ, the worse one counts. */
export function leastFrequentByStop(
    points: readonly StopService[],
): StopService[] {
    const worst = new Map<string, StopService>();
    for (const point of points) {
        const other = worst.get(point.stopId);
        if (!other || isLessFrequent(point, other))
            worst.set(point.stopId, point);
    }
    return [...worst.values()];
}

export function insideBorder(path: Path, boundary: Ring): Path[] {
    const points = path.map(([lat, lng]): Point => [lng, lat]);
    return clipPath(points, boundary).map((part) =>
        part.map(([lng, lat]) => [lat, lng]),
    );
}
