import { z } from "zod";

import type { Point } from "@/live/board";

const LOAD_TIMEOUT_MS = 15_000;
export const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;
const EQUATOR_METERS_PER_PIXEL = 40_075_016.686 / 256;
const MAGNET_PIXELS = 14;
const MAX_MAGNET_METERS = 500;
const TIE_METERS = 0.01;
const NEGLIGIBLE_METERS = 1;
const MAX_DETOUR = 4;

export type RoadMode = "highways" | "roads";

export interface Road {
    kind: RoadMode;
    name: string;
    points: Point[];
}

export interface RoadSnap {
    road: Road;
    at: Point;
    fractionalVertexIndex: number;
}

export interface RoadPath {
    road: Road;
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
        kind,
        name,
        points: decodePath(path, file.bounds),
    }));
}

const loads = new Map<RoadMode, Promise<readonly Road[]>>();

export function loadSnapRoads(mode: RoadMode): Promise<readonly Road[]> {
    let load = loads.get(mode);
    if (!load) {
        load =
            mode === "highways"
                ? fetchRoads(mode)
                : Promise.all([
                      loadSnapRoads("highways"),
                      fetchRoads(mode),
                  ]).then(([highways, roads]) => [...highways, ...roads]);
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

export function crossingOf(
    a: readonly [number, number],
    b: readonly [number, number],
    c: readonly [number, number],
    d: readonly [number, number],
) {
    const [abX, abY] = [b[0] - a[0], b[1] - a[1]];
    const [cdX, cdY] = [d[0] - c[0], d[1] - c[1]];
    const [acX, acY] = [c[0] - a[0], c[1] - a[1]];
    const turn = abX * cdY - abY * cdX;
    if (!turn) return null;
    const t = (acX * cdY - acY * cdX) / turn;
    const share = (acX * abY - acY * abX) / turn;
    if (!(t >= 0 && t <= 1 && share >= 0 && share <= 1)) return null;
    const at: [number, number] = [a[0] + t * abX, a[1] + t * abY];
    return { at, share };
}

export function metersPerPixel(lat: number, zoom: number) {
    return (
        (EQUATOR_METERS_PER_PIXEL * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom
    );
}

export function magnetMeters(lat: number, zoom: number): number {
    return Math.min(
        MAX_MAGNET_METERS,
        MAGNET_PIXELS * metersPerPixel(lat, zoom),
    );
}

export function nearestOn(
    road: Road,
    at: Point,
): RoadSnap & { meters: number } {
    let nearest = {
        road,
        at: road.points[0],
        fractionalVertexIndex: 0,
        meters: Infinity,
    };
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
            fractionalVertexIndex: i + t,
            meters,
        };
    }
    return nearest;
}

type Bounds = { west: number; east: number; south: number; north: number };
const extents = new WeakMap<Road, Bounds>();

export function nearbyRoads(
    roads: readonly Road[],
    [lng, lat]: Point,
    meters: number,
): Road[] {
    const height = meters / METERS_PER_DEGREE;
    const width = height / Math.cos((lat * Math.PI) / 180);
    return roads.filter((road) => {
        let box = extents.get(road);
        if (!box) {
            const [x, y] = road.points[0];
            box = { west: x, east: x, south: y, north: y };
            for (const [x, y] of road.points) {
                box.west = Math.min(box.west, x);
                box.east = Math.max(box.east, x);
                box.south = Math.min(box.south, y);
                box.north = Math.max(box.north, y);
            }
            extents.set(road, box);
        }
        return (
            lng + width >= box.west &&
            lng - width <= box.east &&
            lat + height >= box.south &&
            lat - height <= box.north
        );
    });
}

export function snapToRoad(
    roads: readonly Road[],
    at: Point,
    zoom: number,
    strength = 1,
): RoadSnap | null {
    const reach = magnetMeters(at[1], zoom) * strength;
    let best: ReturnType<typeof nearestOn> | null = null;
    for (const road of nearbyRoads(roads, at, reach)) {
        const found = nearestOn(road, at);
        if (found.meters > reach) continue;
        if (
            !best ||
            found.meters <= best.meters - TIE_METERS ||
            (road.kind === "highways" &&
                best.road.kind === "roads" &&
                found.meters < best.meters + TIE_METERS)
        )
            best = found;
    }
    return best;
}

export function roadPath(from: RoadSnap, to: RoadSnap): RoadPath | null {
    if (from.road !== to.road) return null;
    const { road } = from;
    const [first, last] =
        from.fractionalVertexIndex <= to.fractionalVertexIndex
            ? [from, to]
            : [to, from];
    const bends = road.points
        .slice(
            Math.floor(first.fractionalVertexIndex) + 1,
            Math.ceil(last.fractionalVertexIndex),
        )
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
