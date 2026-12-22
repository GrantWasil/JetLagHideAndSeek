import { z } from "zod";

import type { Point } from "@/live/board";

const LOAD_TIMEOUT_MS = 15_000;
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;
/** Ground size of one CSS pixel at the equator on zoom 0 of the web map. */
const EQUATOR_METERS_PER_PIXEL = 40_075_016.686 / 256;
const MAGNET_PIXELS = 14;
const MAX_MAGNET_METERS = 500;
/** Roads that share an endpoint are equally far from a tap, give or take rounding error. */
const TIE_METERS = 0.01;
/** A bend this close to a border point or to the straight edge adds nothing to the border. */
const NEGLIGIBLE_METERS = 1;
/** Longest way around to follow, in straight-line distances. CO 74 through Bear Creek Canyon needs 3.4. */
const MAX_DETOUR = 4;

export type RoadMode = "highways" | "roads";

export interface Road {
    name: string;
    points: Point[];
}

export interface RoadSnap {
    road: Road;
    at: Point;
    /** Index of the last vertex passed on `road.points`, plus the fraction of the way to the next one. */
    position: number;
}

export interface RoadPath {
    road: Road;
    /** The road's vertices between the two ends, in travel order. None along a straight stretch. */
    bends: Point[];
    meters: number;
}

export function roundPoint([lng, lat]: Point): Point {
    return [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}

const fileSchema = z.object({
    format: z.literal("denver-roads"),
    schema: z.literal(1),
    kind: z.enum(["highways", "roads"]),
    bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    roads: z
        .array(
            z.tuple([
                z.string().min(1).max(80),
                z.array(z.number().int()).min(4),
            ]),
        )
        .min(1),
});

function decodePath(
    path: number[],
    [west, south, east, north]: z.infer<typeof fileSchema>["bounds"],
): Point[] {
    if (path.length % 2) throw new Error("Malformed road path");
    const points: Point[] = [];
    let lng = 0;
    let lat = 0;
    for (let i = 0; i < path.length; i += 2) {
        lng += path[i];
        lat += path[i + 1];
        const point: Point = [lng / 1e6, lat / 1e6];
        if (
            point[0] < west ||
            point[0] > east ||
            point[1] < south ||
            point[1] > north
        )
            throw new Error("Road path leaves the map bounds");
        points.push(point);
    }
    return points;
}

async function fetchRoads(kind: RoadMode): Promise<readonly Road[]> {
    const url = `/live/denver-${kind}.json`;
    const response = await fetch(url, {
        signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
    });
    if (!response.ok)
        throw new Error(`Could not load ${url} (${response.status})`);
    const file = fileSchema.parse(await response.json());
    if (file.kind !== kind) throw new Error(`${url} holds ${file.kind}`);
    return file.roads.map(([name, path]) => ({
        name,
        points: decodePath(path, file.bounds),
    }));
}

const loads = new Map<RoadMode, Promise<readonly Road[]>>();

/** Loads each file once. "roads" starts with the same highway objects that "highways" returns. */
export function loadRoads(mode: RoadMode): Promise<readonly Road[]> {
    let load = loads.get(mode);
    if (!load) {
        load =
            mode === "highways"
                ? fetchRoads(mode)
                : Promise.all([loadRoads("highways"), fetchRoads(mode)]).then(
                      ([highways, roads]) => [...highways, ...roads],
                  );
        loads.set(mode, load);
        load.catch(() => loads.delete(mode));
    }
    return load;
}

export function metersBetween(a: Point, b: Point): number {
    const middle = (((a[1] + b[1]) / 2) * Math.PI) / 180;
    return (
        METERS_PER_DEGREE *
        Math.hypot(a[1] - b[1], (a[0] - b[0]) * Math.cos(middle))
    );
}

/** The point nearest to `at` on the line from `a` to `b`, `t` of the way along. */
export function project(at: Point, a: Point, b: Point) {
    const north = METERS_PER_DEGREE;
    const east = north * Math.cos((at[1] * Math.PI) / 180);
    const ax = (a[0] - at[0]) * east;
    const ay = (a[1] - at[1]) * north;
    const dx = (b[0] - a[0]) * east;
    const dy = (b[1] - a[1]) * north;
    const length = dx * dx + dy * dy;
    const t = length
        ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length))
        : 0;
    return { t, meters: Math.hypot(ax + t * dx, ay + t * dy) };
}

export function magnetMeters(lat: number, zoom: number): number {
    const metersPerPixel =
        (EQUATOR_METERS_PER_PIXEL * Math.cos((lat * Math.PI) / 180)) /
        2 ** zoom;
    return Math.min(MAX_MAGNET_METERS, MAGNET_PIXELS * metersPerPixel);
}

/** The point on `road` nearest to `at`. */
export function nearestOn(
    road: Road,
    at: Point,
): RoadSnap & { meters: number } {
    let nearest = { road, at: road.points[0], position: 0, meters: Infinity };
    for (let i = 0; i < road.points.length - 1; i++) {
        const a = road.points[i];
        const b = road.points[i + 1];
        const { t, meters } = project(at, a, b);
        if (meters > nearest.meters - TIE_METERS) continue;
        nearest = {
            road,
            at: roundPoint([
                a[0] + t * (b[0] - a[0]),
                a[1] + t * (b[1] - a[1]),
            ]),
            position: i + t,
            meters,
        };
    }
    return nearest;
}

/** Finds the closest road within a fingertip of `at`. The first road listed wins a tie. */
export function snapToRoad(
    roads: readonly Road[],
    at: Point,
    zoom: number,
): RoadSnap | null {
    let reach = magnetMeters(at[1], zoom);
    let snap: RoadSnap | null = null;
    for (const road of roads) {
        const { meters, ...found } = nearestOn(road, at);
        if (meters > reach - TIE_METERS) continue;
        reach = meters;
        snap = found;
    }
    return snap;
}

/**
 * Follows the road between two snapped points. Returns null on different
 * roads or where the road takes a long way around.
 */
export function roadPath(from: RoadSnap, to: RoadSnap): RoadPath | null {
    if (from.road !== to.road) return null;
    const { road } = from;
    const [first, last] =
        from.position <= to.position ? [from, to] : [to, from];
    const bends = road.points
        .slice(Math.floor(first.position) + 1, Math.ceil(last.position))
        .filter(
            (bend) =>
                metersBetween(bend, first.at) > NEGLIGIBLE_METERS &&
                metersBetween(bend, last.at) > NEGLIGIBLE_METERS,
        );
    const path = [first.at, ...bends, last.at];
    const meters = path
        .slice(1)
        .reduce((sum, point, i) => sum + metersBetween(path[i], point), 0);
    if (meters > MAX_DETOUR * metersBetween(first.at, last.at)) return null;
    const straight = bends.every(
        (bend) => project(bend, first.at, last.at).meters <= NEGLIGIBLE_METERS,
    );
    if (straight) return { road, bends: [], meters };
    return { road, bends: first === from ? bends : bends.reverse(), meters };
}

/** The bends of `roadPath`, or none where a straight edge serves better. */
export function roadBends(from: RoadSnap, to: RoadSnap): Point[] {
    return roadPath(from, to)?.bends ?? [];
}
