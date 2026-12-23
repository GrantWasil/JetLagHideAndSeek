import { type Point, type Ring, ringContains } from "@/live/board";
import { loadLine, type TransitLine } from "@/live/lines";
import {
    type LineService,
    reachAt,
    type ReachProfile,
    type StopService,
} from "@/live/setup/service";
import { type Catalog, dateProblem, serviceDay } from "@/live/transit";

type Path = TransitLine["paths"][number];
type Band = { label: string; color: string };

const DAY_MINUTES = 24 * 60;

function dateBefore(date: string): string {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0, 10);
}

/** Leaves out lines that don't run on the date, and rejects when no line loads. */
async function linesOn(
    catalog: Catalog,
    date: string,
    lines: readonly LineService[],
): Promise<Map<string, TransitLine>> {
    const { routes } = serviceDay({ ...catalog }, date);
    const running = new Set(routes.map(({ id }) => id));
    const loads = await Promise.allSettled(
        lines
            .filter(({ routeId }) => running.has(routeId))
            .map(({ routeId }) =>
                loadLine({
                    catalog,
                    feedVersion: catalog.feedVersion,
                    date,
                    routeId,
                }),
            ),
    );
    const loaded = new Map<string, TransitLine>();
    for (const load of loads)
        if (load.status === "fulfilled")
            loaded.set(load.value.routeId, load.value);
    const failed = loads.find((load) => load.status === "rejected");
    if (failed && loaded.size === 0) throw failed.reason;
    return loaded;
}

/**
 * Trips from the night before can use a line, branch or stop that the date
 * itself doesn't have. Those lines also get the shapes of the date before.
 * A line without a shape on either date is left out. Rejects when the line
 * map can't load or belongs to another schedule.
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
    const earlier = await linesOn(catalog, before, late).catch((error) => {
        // Once one line has loaded, the shared line map is sound.
        if (shapes.size > 0) return new Map<string, TransitLine>();
        throw error;
    });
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

/** A line or stop with too few trips for a typical gap is "Rare". */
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

/** `hits` counts the departures that reach a stop, out of `total`. */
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

/** How far along a to b, from 0 to 1, the segment meets the ring. */
function crossings(a: Point, b: Point, ring: Ring): number[] {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const [west, east] = dx < 0 ? [b[0], a[0]] : [a[0], b[0]];
    const [south, north] = dy < 0 ? [b[1], a[1]] : [a[1], b[1]];
    const found: number[] = [];
    for (let i = 1; i < ring.length; i++) {
        const [c, d] = [ring[i - 1], ring[i]];
        if (
            (c[0] < west && d[0] < west) ||
            (c[0] > east && d[0] > east) ||
            (c[1] < south && d[1] < south) ||
            (c[1] > north && d[1] > north)
        )
            continue;
        const [ex, ey] = [d[0] - c[0], d[1] - c[1]];
        const turn = dx * ey - dy * ex;
        if (turn === 0) continue;
        const along = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / turn;
        const onEdge = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / turn;
        if (along >= 0 && along <= 1 && onEdge >= 0 && onEdge <= 1)
            found.push(along);
    }
    return found.sort((x, y) => x - y);
}

/** The parts of a path inside the border, cut where the path crosses it. */
export function insideBorder(path: Path, boundary: Ring): Path[] {
    const parts: Path[] = [];
    let part: Path = [];
    const finish = () => {
        if (part.length > 1) parts.push(part);
        part = [];
    };
    const contains = ([lat, lng]: Path[number]) =>
        ringContains(boundary, [lng, lat]);
    let inside = contains(path[0]);
    for (let i = 1; i < path.length; i++) {
        const [from, to] = [path[i - 1], path[i]];
        const cuts = crossings([from[1], from[0]], [to[1], to[0]], boundary);
        const at = (along: number): Path[number] => [
            from[0] + (to[0] - from[0]) * along,
            from[1] + (to[1] - from[1]) * along,
        ];
        const ends = [...new Set([0, ...cuts, 1])];
        for (let j = 1; j < ends.length; j++) {
            if (cuts.length > 0)
                inside = contains(at((ends[j - 1] + ends[j]) / 2));
            if (!inside) finish();
            else {
                if (part.length === 0) part.push(at(ends[j - 1]));
                part.push(at(ends[j]));
            }
        }
    }
    finish();
    return parts;
}
