import { METERS_PER_MILE, unit, type Vector } from "@/live/analysis/sphere";
import type { DayStop } from "@/live/transit";

const WGS84_SEMI_MAJOR_METERS = 6_378_137;
const ECCENTRICITY_SQUARED = 0.0066943799901413165;
const MIN_SHARE_OF_WIDEST_GAP = 0.9;

export interface SpacingInput {
    candidates: readonly DayStop[];
    retained: readonly DayStop[];
    slots: number;
    radiusMiles: number;
}

interface Place {
    stop: DayStop;
    at: Vector;
    gapSquared: number;
}

function earthPoint(stop: DayStop): Vector {
    const [x, y, z] = unit(stop);
    const normal =
        WGS84_SEMI_MAJOR_METERS / Math.sqrt(1 - ECCENTRICITY_SQUARED * z * z);
    return [normal * x, normal * y, normal * z * (1 - ECCENTRICITY_SQUARED)];
}

function squaredMeters(a: Vector, b: Vector): number {
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function byService({ stop: a }: Place, { stop: b }: Place): number {
    return (
        Number(b.mode === "rail") - Number(a.mode === "rail") ||
        b.alightRouteIds.length - a.alightRouteIds.length
    );
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function spacedStops({
    candidates,
    retained,
    slots,
    radiusMiles,
}: SpacingInput): string[] {
    const seen = new Set(retained.map((stop) => stop.id));
    const open: Place[] = [];
    for (const stop of candidates) {
        if (seen.has(stop.id)) continue;
        seen.add(stop.id);
        open.push({ stop, at: earthPoint(stop), gapSquared: Infinity });
    }
    open.sort((a, b) => byService(a, b) || byId(a.stop.id, b.stop.id));
    const ids: string[] = [];
    let widestSquared = Infinity;
    function keepAwayFrom(at: Vector) {
        widestSquared = 0;
        for (const place of open) {
            place.gapSquared = Math.min(
                place.gapSquared,
                squaredMeters(place.at, at),
            );
            widestSquared = Math.max(widestSquared, place.gapSquared);
        }
    }
    function pick(place: Place) {
        open.splice(open.indexOf(place), 1);
        ids.push(place.stop.id);
        if (ids.length < slots) keepAwayFrom(place.at);
    }

    for (const stop of retained) keepAwayFrom(earthPoint(stop));
    const diameterSquared = (2 * radiusMiles * METERS_PER_MILE) ** 2;
    for (const station of open.filter(({ stop }) => stop.mode === "rail"))
        if (ids.length < slots && station.gapSquared >= diameterSquared)
            pick(station);

    while (ids.length < slots && open.length > 0) {
        const thresholdSquared = widestSquared * MIN_SHARE_OF_WIDEST_GAP ** 2;
        let best: Place | undefined;
        for (const place of open) {
            if (place.gapSquared < thresholdSquared) continue;
            if (best && byService(best, place) !== 0) break;
            if (!best || place.gapSquared > best.gapSquared) best = place;
        }
        if (!best) break;
        pick(best);
    }
    return ids;
}
