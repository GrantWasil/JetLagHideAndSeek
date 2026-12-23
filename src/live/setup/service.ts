import { type Ring, ringContains } from "@/live/board";
import { reachableStops, type Timetable } from "@/live/setup/timetable";

const PICKUP = 1;
const DAY_MINUTES = 24 * 60;
const SAMPLE_STEP_MINUTES = 5;
const MAX_SAMPLES = 24;
const MAX_STOPS = 65_535;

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

/** Which of `stopIds` each whole departure minute in the hours reaches. */
export type ReachProfile = {
    startMinute: number;
    stopIds: string[];
    /** For each stop, the number of departure minutes that reach it. */
    hits: Uint16Array;
    /** For each minute from `startMinute`, the number of stops it reaches. */
    counts: Uint16Array;
    /**
     * Read it with `reachAt`. Each minute has a row of whole bytes with one bit
     * per stop, lowest bit first.
     */
    reached: Uint8Array;
};

export type ServiceReport = {
    lines: LineService[];
    /** Chart points. Only `profile` tells whether every departure reaches a stop. */
    samples: ReachSample[];
    /** Present when the query has an origin. */
    profile?: ReachProfile;
};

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
    const lines = new Map<string, Map<string, Pickups>>();
    for (const pattern of patterns) {
        const { routeId, direction, dayOffset, starts } = pattern;
        pattern.platforms.forEach((platform, call) => {
            if (!inside[platform] || !(pattern.flags[call] & PICKUP)) return;
            const inHours = starts
                .map((start) => start + pattern.departures[call])
                .filter((s) => s >= startMinute * 60 && s < endMinute * 60);
            if (dayOffset !== 0 && inHours.length === 0) return;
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

function profileReach(
    timetable: Timetable,
    { startMinute, endMinute, hidingMinutes, stopIds }: ServiceQuery,
    origin: NonNullable<ServiceQuery["origin"]>,
): ReachProfile {
    if (stopIds.length > MAX_STOPS)
        throw new RangeError(`Can't count more than ${MAX_STOPS} stops`);
    const rowBytes = Math.ceil(stopIds.length / 8);
    const hits = new Uint16Array(stopIds.length);
    const counts = new Uint16Array(endMinute - startMinute);
    const reached = new Uint8Array(counts.length * rowBytes);
    for (let minute = 0; minute < counts.length; minute++) {
        const arrivals = reachableStops(timetable, {
            origin,
            departureMinutes: startMinute + minute,
            hidingMinutes,
        });
        stopIds.forEach((id, stop) => {
            if (!arrivals.has(id)) return;
            hits[stop]++;
            counts[minute]++;
            reached[minute * rowBytes + (stop >> 3)] |= 1 << (stop & 7);
        });
    }
    return { startMinute, stopIds, hits, counts, reached };
}

/** Throws a `RangeError` unless `departureMinutes` is a whole minute in the hours. */
export function reachAt(
    { startMinute, stopIds, counts, reached }: ReachProfile,
    departureMinutes: number,
): ReachSample {
    const minute = departureMinutes - startMinute;
    if (counts[minute] === undefined)
        throw new RangeError(`No departure at minute ${departureMinutes}`);
    const row = minute * (reached.length / counts.length);
    return {
        departureMinutes,
        reachedIds: stopIds.filter(
            (_, stop) => reached[row + (stop >> 3)] & (1 << (stop & 7)),
        ),
    };
}

/**
 * `timetable` must cover the hours plus `hidingMinutes`, including the
 * neighboring dates that `loadTimetable` adds for that window.
 */
export function analyzeService(
    timetable: Timetable,
    query: ServiceQuery,
): ServiceReport {
    const { startMinute, endMinute, origin } = query;
    if (
        !(
            Number.isInteger(startMinute) &&
            Number.isInteger(endMinute) &&
            startMinute >= 0 &&
            startMinute < endMinute &&
            endMinute <= DAY_MINUTES
        )
    )
        throw new RangeError(
            "The hours must start and end at whole minutes on the same date",
        );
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
    const profile = profileReach(timetable, query, origin);
    const samples = sampleDepartures(query).map((departureMinutes) =>
        reachAt(profile, departureMinutes),
    );
    return { lines, samples, profile };
}
