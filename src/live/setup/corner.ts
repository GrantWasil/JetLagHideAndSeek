import type { Point } from "@/live/board";
import {
    crossingOf,
    magnetMeters,
    metersBetween,
    nearbyRoads,
    nearestOn,
    type Road,
    type RoadPath,
    roadPath,
    type RoadSnap,
    roundPoint,
    snapToRoad,
} from "@/live/setup/roads";

/** Some mapped roads stop this short of the road they join. */
export const JUNCTION_METERS = 15;
const MIDDLES = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8];
const MIN_STEP = 0.25;

export interface Corner {
    at: Point;
    roads: readonly RoadSnap[];
}

export interface Magnet {
    roads: readonly Road[];
    zoom: number;
}

function byHand(at: Point): Corner {
    return { at: roundPoint(at), roads: [] };
}

export function sharedRoad(from: Corner, to: Corner): RoadPath | null {
    let shortest: RoadPath | null = null;
    for (const start of from.roads) {
        for (const end of to.roads) {
            const path = roadPath(start, end);
            if (path && !(shortest && shortest.meters <= path.meters))
                shortest = path;
        }
    }
    return shortest;
}

export function legBetween(from: Corner, to: Corner): Point[] {
    return [from.at, ...(sharedRoad(from, to)?.bends ?? []), to.at];
}

function pointAlong(line: readonly Point[], meters: number): Point {
    let left = meters;
    let i = 0;
    while (i < line.length - 2 && metersBetween(line[i], line[i + 1]) < left)
        left -= metersBetween(line[i], line[++i]);
    const [a, b] = [line[i], line[i + 1]];
    const t = Math.min(1, left / (metersBetween(a, b) || 1));
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

export function middleOf(from: Corner, to: Corner): Corner {
    const path = sharedRoad(from, to);
    if (!path)
        return byHand([
            (from.at[0] + to.at[0]) / 2,
            (from.at[1] + to.at[1]) / 2,
        ]);
    const line = [from.at, ...path.bends, to.at];
    const middles = MIDDLES.map((share): Corner => {
        const at = pointAlong(line, share * path.meters);
        const snap = nearestOn(path.road, at);
        return { at: snap.at, roads: [snap] };
    });
    return (
        middles.find(
            (middle) => sharedRoad(from, middle) && sharedRoad(middle, to),
        ) ?? middles[0]
    );
}

function crossings(one: Road, other: Road): Point[] {
    const found: Point[] = [];
    for (let i = 0; i < one.points.length - 1; i++) {
        for (let j = 0; j < other.points.length - 1; j++) {
            const hit = crossingOf(
                one.points[i],
                one.points[i + 1],
                other.points[j],
                other.points[j + 1],
            );
            if (hit) found.push(roundPoint(hit.at));
        }
    }
    return found;
}

function junctionsOn(road: Road, { roads, zoom }: Magnet, at: Point): Corner[] {
    const reach = magnetMeters(at[1], zoom);
    const distance = reach + JUNCTION_METERS;
    const near = nearbyRoads(roads, at, distance).filter(
        (other) => nearestOn(other, at).meters <= distance,
    );
    return near
        .flatMap((other) => [
            other.points[0],
            other.points[other.points.length - 1],
            ...(other === road ? [] : crossings(road, other)),
        ])
        .filter((point) => metersBetween(point, at) <= reach)
        .map((point) => ({
            at: point,
            roads: near
                .map((other) => nearestOn(other, point))
                .filter(({ meters }) => meters <= JUNCTION_METERS),
        }))
        .filter(
            (corner) =>
                corner.roads.length > 1 &&
                corner.roads.some((snap) => snap.road === road),
        );
}

/** Some streets are mapped once per direction. Stay on the line that a neighboring corner uses. */
function sameLine(
    snap: RoadSnap,
    { zoom }: Magnet,
    at: Point,
    beside: readonly Corner[],
): RoadSnap {
    const lines = beside
        .flatMap((corner) => corner.roads)
        .filter(({ road }) => road.name === snap.road.name);
    if (!lines.length || lines.some(({ road }) => road === snap.road))
        return snap;
    const other = nearestOn(lines[0].road, at);
    return other.meters <= magnetMeters(at[1], zoom) ? other : snap;
}

function snapsNear(
    magnet: Magnet,
    at: Point,
    beside: readonly Corner[],
): Corner[] {
    const nearest = snapToRoad(magnet.roads, at, magnet.zoom);
    if (!nearest) return [];
    const snap = sameLine(nearest, magnet, at, beside);
    const joined = (corner: Corner) =>
        beside.filter((other) =>
            other.roads.some(({ road }) =>
                corner.roads.some((mine) => mine.road === road),
            ),
        ).length;
    const [junction] = junctionsOn(snap.road, magnet, at).sort(
        (a, b) =>
            joined(b) - joined(a) ||
            metersBetween(a.at, at) - metersBetween(b.at, at),
    );
    const onRoad = { at: snap.at, roads: [snap] };
    return junction ? [junction, onRoad] : [onRoad];
}

export function placeCorner(
    magnet: Magnet | null,
    to: Point,
    beside: readonly Corner[],
): Corner {
    return (magnet && snapsNear(magnet, to, beside)[0]) ?? byHand(to);
}

export function stepCorner(
    magnet: Magnet | null,
    to: Point,
    beside: readonly Corner[],
    from: Point,
): Corner {
    const snaps = magnet ? snapsNear(magnet, to, beside) : [];
    const [x, y] = [to[0] - from[0], to[1] - from[1]];
    return (
        snaps.find(
            ({ at }) =>
                (at[0] - from[0]) * x + (at[1] - from[1]) * y >=
                MIN_STEP * (x * x + y * y),
        ) ?? byHand(to)
    );
}
