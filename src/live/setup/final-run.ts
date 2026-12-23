import {
    DETOUR,
    METERS_PER_DEGREE,
    metersBetween,
} from "@/live/setup/timetable";
import type { TransitStop } from "@/live/transit";

const METERS_PER_MILE = 1609.344;
const MAX_RUN_MILES = 0.5;
const SECONDS_PER_MILE = 12 * 60;
const MAX_LAT = (MAX_RUN_MILES * METERS_PER_MILE) / DETOUR / METERS_PER_DEGREE;

type Run = { to: number; seconds: number };

export type FinalRun = ReturnType<typeof buildFinalRun>;

/**
 * Pass every stop of the day once and reuse the result for each departure. It
 * takes the elapsed seconds from `reachableStops` and returns them unchanged,
 * plus the earliest finish at each other stop that one run from a ride's stop
 * reaches in time. This is a planning estimate, not a rule about where hiders
 * may finish.
 */
export function buildFinalRun(
    stops: readonly Pick<TransitStop, "id" | "lat" | "lng">[],
): (
    rides: ReadonlyMap<string, number>,
    hidingMinutes: number,
) => Map<string, number> {
    const indexById = new Map(stops.map(({ id }, index) => [id, index]));
    const runsFrom = stops.map((): Run[] => []);
    const northward = stops
        .map((_, index) => index)
        .sort((a, b) => stops[a].lat - stops[b].lat);
    northward.forEach((a, position) => {
        for (let next = position + 1; next < northward.length; next++) {
            const b = northward[next];
            if (stops[b].lat - stops[a].lat > MAX_LAT) break;
            const miles =
                (metersBetween(stops[a], stops[b]) * DETOUR) / METERS_PER_MILE;
            if (miles > MAX_RUN_MILES) continue;
            const seconds = Math.ceil(miles * SECONDS_PER_MILE);
            runsFrom[a].push({ to: b, seconds });
            runsFrom[b].push({ to: a, seconds });
        }
    });

    return (rides, hidingMinutes) => {
        const earliest = new Float64Array(stops.length).fill(Infinity);
        for (const [id, arrival] of rides) {
            const from = indexById.get(id);
            if (from === undefined) continue;
            for (const { to, seconds } of runsFrom[from])
                earliest[to] = Math.min(earliest[to], arrival + seconds);
        }
        const finishes = new Map(rides);
        earliest.forEach((finish, index) => {
            const { id } = stops[index];
            if (finish <= hidingMinutes * 60 && !rides.has(id))
                finishes.set(id, finish);
        });
        return finishes;
    };
}
