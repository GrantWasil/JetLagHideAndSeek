import { type Ring, ringContains } from "@/live/board";
import { reachableStops, type Timetable } from "@/live/setup/timetable";

const PICKUP = 1;
const DAY_MINUTES = 24 * 60;
/** RTD starts a date's trips from 2:23 a.m. until 2:09 a.m. the next day. */
const FIRST_START_MINUTES = 2 * 60 + 15;
const SAMPLE_STEP_MINUTES = 5;
const MAX_SAMPLES = 24;

export type ServiceQuery = {
    date: string;
    startMinute: number;
    endMinute: number;
    boundary: Ring;
    hidingMinutes: number;
    stopIds: string[];
    origin?: { lat: number; lng: number };
    feedVersion?: string;
};

export type StopService = {
    stopId: string;
    direction: 0 | 1;
    count: number;
    /** Median gap between pickups, or null with fewer than two. */
    typicalMinutes: number | null;
    /** Longest gap, counting the start and end of the hours as edges. */
    longestMinutes: number;
};

export type LineService = {
    routeId: string;
    /** Upper median of the points, or null when at least half have no typical gap. */
    typicalMinutes: number | null;
    longestMinutes: number;
    points: StopService[];
};

export type ReachSample = { departureMinutes: number; reachedIds: string[] };

export type ServiceReport = { lines: LineService[]; samples: ReachSample[] };

type Hours = Pick<ServiceQuery, "startMinute" | "endMinute">;
type Pickups = { stopId: string; direction: 0 | 1; seconds: Set<number> };

function pickupsByLine(
    { platforms, patterns }: Timetable,
    boundary: Ring,
    { startMinute, endMinute }: Hours,
) {
    const inside = platforms.map(({ lng, lat }) =>
        ringContains(boundary, [lng, lat]),
    );
    const startsOnDate = (second: number) =>
        second >= FIRST_START_MINUTES * 60 &&
        second < (FIRST_START_MINUTES + DAY_MINUTES) * 60;
    const lines = new Map<string, Map<string, Pickups>>();
    for (const pattern of patterns) {
        const { routeId, direction, starts } = pattern;
        const runsOnDate = starts.some(startsOnDate);
        pattern.platforms.forEach((platform, call) => {
            if (!inside[platform] || !(pattern.flags[call] & PICKUP)) return;
            const inHours = starts
                .map((start) => start + pattern.departures[call])
                .filter((s) => s >= startMinute * 60 && s < endMinute * 60);
            if (!runsOnDate && inHours.length === 0) return;
            if (routeId === null || direction === null)
                throw new Error(
                    "The RTD timetable does not name every trip's line and direction",
                );
            const { stopId } = platforms[platform];
            const key = `${stopId} ${direction}`;
            const line = lines.get(routeId) ?? new Map<string, Pickups>();
            const point = line.get(key) ?? {
                stopId,
                direction,
                seconds: new Set(),
            };
            for (const second of inHours) point.seconds.add(second);
            lines.set(routeId, line.set(key, point));
        });
    }
    return lines;
}

function median(values: number[]): number | null {
    const sorted = values.sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    if (sorted.length % 2 === 1) return sorted[middle];
    return sorted.length ? (sorted[middle - 1] + sorted[middle]) / 2 : null;
}

function measureStop(
    { stopId, direction, seconds }: Pickups,
    { startMinute, endMinute }: Hours,
): StopService {
    const edges = [
        startMinute * 60,
        ...[...seconds].sort((a, b) => a - b),
        endMinute * 60,
    ];
    const gaps = edges.slice(1).map((second, i) => (second - edges[i]) / 60);
    return {
        stopId,
        direction,
        count: seconds.size,
        typicalMinutes: median(gaps.slice(1, -1)),
        longestMinutes: Math.max(...gaps),
    };
}

type Spacing = Omit<StopService, "stopId" | "direction">;

function compareSpacing(a: Spacing, b: Spacing): number {
    const sparseLast = ({ typicalMinutes, count }: Spacing) =>
        typicalMinutes ?? DAY_MINUTES + (count > 0 ? 1 : 2);
    return sparseLast(a) - sparseLast(b) || a.longestMinutes - b.longestMinutes;
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function measureLine(
    routeId: string,
    pickups: Iterable<Pickups>,
    hours: Hours,
): LineService {
    const points = [...pickups]
        .map((stop) => measureStop(stop, hours))
        .sort(
            (a, b) =>
                compareSpacing(a, b) ||
                compareIds(a.stopId, b.stopId) ||
                a.direction - b.direction,
        );
    return {
        routeId,
        typicalMinutes: points[points.length >> 1].typicalMinutes,
        longestMinutes: Math.max(...points.map((p) => p.longestMinutes)),
        points,
    };
}

/**
 * Longer hours get one departure in each of 24 equal parts. The squares keep
 * the position inside a part from repeating in step with a headway.
 */
function sampleDepartures({ startMinute, endMinute }: Hours): number[] {
    const length = endMinute - startMinute;
    const steps = Math.ceil(length / SAMPLE_STEP_MINUTES);
    if (steps <= MAX_SAMPLES)
        return Array.from(
            { length: steps },
            (_, i) => startMinute + i * SAMPLE_STEP_MINUTES,
        );
    return Array.from({ length: MAX_SAMPLES }, (_, i) => {
        const from = Math.floor((i * length) / MAX_SAMPLES);
        const to = Math.floor(((i + 1) * length) / MAX_SAMPLES);
        const position = (i * i * Math.SQRT2) % 1;
        return startMinute + from + Math.floor((to - from) * position);
    });
}

/**
 * `timetable` must cover the hours plus `hidingMinutes`, including the
 * neighboring dates that `loadTimetable` adds for that window.
 */
export function analyzeService(
    timetable: Timetable,
    query: ServiceQuery,
): ServiceReport {
    const { startMinute, endMinute, hidingMinutes, origin } = query;
    if (
        !(
            startMinute >= 0 &&
            startMinute < endMinute &&
            endMinute <= DAY_MINUTES
        )
    )
        throw new RangeError("The hours must start and end on the same date");
    const lines = [...pickupsByLine(timetable, query.boundary, query)]
        .map(([routeId, stops]) => measureLine(routeId, stops.values(), query))
        .sort(
            (a, b) =>
                compareSpacing(
                    { ...a, count: a.points[0].count },
                    { ...b, count: b.points[0].count },
                ) || compareIds(a.routeId, b.routeId),
        );
    if (!origin) return { lines, samples: [] };
    const samples = sampleDepartures(query).map((departureMinutes) => {
        const reached = reachableStops(timetable, {
            origin,
            departureMinutes,
            hidingMinutes,
        });
        return {
            departureMinutes,
            reachedIds: query.stopIds.filter((id) => reached.has(id)),
        };
    });
    return { lines, samples };
}
