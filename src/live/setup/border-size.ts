import { type Point, ringAreaSqMi } from "@/live/board";
import { closeRing, type Corners, traceBorder } from "@/live/setup/border";
import type { Corner, Magnet } from "@/live/setup/corner";
import {
    magnetMeters,
    metersBetween,
    roundPoint,
    snapToRoad,
} from "@/live/setup/roads";

const MAX_ROUNDING_SQ_MI = 0.01;
const AREA_TOLERANCE = 0.005;
const MAGNET_STRENGTHS = [1, 0.5, 0.25, 0];
type FitPass = "follow" | number;

function fittedCorner(
    at: Point,
    original: Corner,
    magnet: Magnet | null,
    pass: FitPass,
): Corner {
    if (!magnet || pass === 0) return { at: roundPoint(at), roads: [] };
    const { roads, zoom } = magnet;
    if (pass === "follow" && original.roads.length) {
        const chosen = original.roads
            .map(({ road }) => road)
            .filter((road) => roads.includes(road));
        if (
            chosen.length > 1 &&
            chosen.length === original.roads.length &&
            metersBetween(original.at, at) <= magnetMeters(at[1], zoom)
        )
            return original;
        const same = snapToRoad(chosen, at, zoom);
        if (same) return { at: same.at, roads: [same] };
    }
    const snap = snapToRoad(roads, at, zoom, pass === "follow" ? 1 : pass);
    return snap
        ? { at: snap.at, roads: [snap] }
        : { at: roundPoint(at), roads: [] };
}

export function fitToGuide(
    corners: Corners,
    target: number,
    magnet: Magnet | null,
): Corners | null {
    const points = corners.map(({ at }) => at);
    const center = (axis: 0 | 1) => {
        const values = points.map((p) => p[axis]);
        return (Math.min(...values) + Math.max(...values)) / 2;
    };
    const [x, y] = [center(0), center(1)];
    const area = ringAreaSqMi(closeRing(points));
    if (area === 0) return null;

    const goal = target - Math.min(MAX_ROUNDING_SQ_MI, target / 1000);
    const initial = Math.sqrt(goal / area);
    const resize = (scale: number) =>
        points.map(
            ([lng, lat]): Point => [
                x + (lng - x) * scale,
                y + (lat - y) * scale,
            ],
        );
    let best: Corners | null = null;
    let bestArea = 0;
    const passes: FitPass[] = magnet ? [...MAGNET_STRENGTHS] : [0];
    if (magnet && corners.some((corner) => corner.roads.length))
        passes.unshift("follow");
    for (const pass of passes) {
        let scale = initial;
        let low = 0;
        let high = Infinity;
        for (let attempt = 0; attempt < 8; attempt++) {
            const scaled = resize(scale);
            if (
                scaled.some(
                    ([lng, lat]) => Math.abs(lng) > 180 || Math.abs(lat) > 85,
                )
            )
                break;
            const candidate = scaled.map((at, i) =>
                fittedCorner(at, corners[i], magnet, pass),
            );
            const { problem, ring } = traceBorder(candidate);
            if (problem) break;
            const size = ringAreaSqMi(ring);
            if (size <= target && size > bestArea) {
                best = candidate;
                bestArea = size;
                if (target - size < Math.min(0.05, target / 500)) return best;
            }
            if (size > target) high = scale;
            else low = scale;
            const next = scale * Math.sqrt(goal / size);
            scale = low < next && next < high ? next : (low + high) / 2;
        }
        if (bestArea >= target * (1 - AREA_TOLERANCE)) return best;
    }
    return best;
}
