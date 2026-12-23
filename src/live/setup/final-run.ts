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

export function buildFinalRun(
    dayStops: readonly Pick<TransitStop, "id" | "lat" | "lng">[],
): (
    rides: ReadonlyMap<string, number>,
    hidingMinutes: number,
) => Map<string, number> {
    const indexById = new Map(dayStops.map(({ id }, index) => [id, index]));
    const runsFrom = dayStops.map((): Run[] => []);
    const northward = dayStops
        .map((_, index) => index)
        .sort((a, b) => dayStops[a].lat - dayStops[b].lat);
    northward.forEach((a, position) => {
        for (let next = position + 1; next < northward.length; next++) {
            const b = northward[next];
            if (dayStops[b].lat - dayStops[a].lat > MAX_LAT) break;
            const miles =
                (metersBetween(dayStops[a], dayStops[b]) * DETOUR) /
                METERS_PER_MILE;
            if (miles > MAX_RUN_MILES) continue;
            const seconds = Math.ceil(miles * SECONDS_PER_MILE);
            runsFrom[a].push({ to: b, seconds });
            runsFrom[b].push({ to: a, seconds });
        }
    });

    return (rides, hidingMinutes) => {
        const earliest = new Float64Array(dayStops.length).fill(Infinity);
        for (const [id, arrival] of rides) {
            const from = indexById.get(id);
            if (from === undefined) continue;
            for (const { to, seconds } of runsFrom[from])
                earliest[to] = Math.min(earliest[to], arrival + seconds);
        }
        const runOnly = new Map<string, number>();
        earliest.forEach((finish, index) => {
            const { id } = dayStops[index];
            if (finish <= hidingMinutes * 60 && !rides.has(id))
                runOnly.set(id, finish);
        });
        return runOnly;
    };
}
