import { type Point, ringAreaSqMi } from "@/live/board";
import { closeRing, type Corners, traceBorder } from "@/live/setup/border";
import type { Corner, Magnet } from "@/live/setup/corner";
import { roundPoint, snapToRoad } from "@/live/setup/roads";

const MAX_ROUNDING_SQ_MI = 0.01;
const AREA_TOLERANCE = 0.005;
const MAGNET_STRENGTHS = [1, 0.5, 0.25, 0];

function fittedCorner(
    at: Point,
    magnet: Magnet | null,
    strength: number,
): Corner {
    const snap =
        magnet &&
        strength > 0 &&
        snapToRoad(magnet.roads, at, magnet.zoom, strength);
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
    for (const strength of magnet ? MAGNET_STRENGTHS : [0]) {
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
            const candidate = scaled.map((at) =>
                fittedCorner(at, magnet, strength),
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
