import { z } from "zod";

import {
    type Catalog,
    dateProblem,
    scheduledServices,
    type ServiceDay,
} from "@/live/transit";

const FOLDER = "/live/times";
const FORMAT = "denver-timetable";
const SCHEMA = 1;
const PICKUP = 1;
const DROP_OFF = 2;

const DAY_MINUTES = 24 * 60;
/** No trip runs later than this into the next calendar day. */
const LAST_ARRIVAL_MINUTES = 4 * 60;

const MAX_VEHICLES = 3;
const ORIGIN_METERS = 450;
const BOARDING_SECONDS = 45;
const TRANSFER_METERS = 300;
const TRANSFER_SECONDS = 90;
export const DETOUR = 1.23;
const WALK_METERS_PER_SECOND = 1.25;
export const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;

const fileSchema = z.object({
    format: z.literal(FORMAT),
    schema: z.literal(SCHEMA),
    feedVersion: z.string(),
    sha256: z.string(),
    service: z.string().optional(),
    platforms: z.array(z.unknown()).optional(),
    patterns: z.array(z.unknown()).optional(),
});
const platformSchema = z
    .tuple([
        z.string(),
        z.number().min(-90).max(90),
        z.number().min(-180).max(180),
    ])
    .rest(z.string());
const lineSchema = z
    .tuple([z.string(), z.union([z.literal(0), z.literal(1), z.null()])])
    .rest(z.unknown());

type Point = { lat: number; lng: number };
type Platform = Point & { stopId: string; stationId?: string };
type Walk = { to: number; seconds: number };

type Line = {
    routeId: string | null;
    direction: 0 | 1 | null;
};

type Pattern = Line & {
    /** Days from the timetable's date to the date these trips belong to. */
    dayOffset: number;
    platforms: Int32Array;
    flags: Uint8Array;
    arrivals: Int32Array;
    departures: Int32Array;
    starts: Int32Array;
};

export interface Timetable {
    date: string;
    dropOffIds: ReadonlySet<string>;
    platforms: Platform[];
    patterns: Pattern[];
    transfers: Walk[][];
}

interface TravelWindow {
    startMinute: number;
    endMinute: number;
}

export interface ReachQuery {
    origin: Point;
    departureMinutes: number;
    hidingMinutes: number;
}

export function metersBetween(a: Point, b: Point): number {
    const middle = (((a.lat + b.lat) / 2) * Math.PI) / 180;
    return (
        METERS_PER_DEGREE *
        Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos(middle))
    );
}

const walkSeconds = (meters: number) =>
    Math.ceil((meters * DETOUR) / WALK_METERS_PER_SECOND);

async function fetchRows(
    catalog: Catalog,
    signal?: AbortSignal,
    service?: string,
): Promise<unknown[]> {
    const url = `${FOLDER}/${service ? `service-${service}` : "platforms"}.json`;
    const response = await fetch(url, { signal });
    if (!response.ok)
        throw new Error(`Could not load ${url} (${response.status})`);
    const { data: file } = fileSchema.safeParse(await response.json());
    if (!file || file.service !== service)
        throw new Error(`${url} is not a timetable this app can read`);
    if (
        file.sha256 !== catalog.source.sha256 ||
        file.feedVersion !== catalog.feedVersion
    )
        throw new Error(`${url} does not match the loaded RTD schedule`);
    const rows = service ? file.patterns : file.platforms;
    if (!rows?.length) throw new Error(`${url} is empty`);
    return rows;
}

function parsePlatform(row: unknown): Platform {
    const { data } = platformSchema.safeParse(row);
    if (!data) throw new Error("Malformed timetable platform");
    const [id, lat, lng, destination, stationId = destination] = data;
    return { stopId: destination ?? id, stationId, lat, lng };
}

const isCount = (value: unknown): value is number =>
    typeof value === "number" && (value | 0) === value && value >= 0;

function parseLine(fields: unknown[], routes: Catalog["routeById"]): Line {
    if (fields.length === 0) return { routeId: null, direction: null };
    const { data } = lineSchema.safeParse(fields);
    if (!data || !routes.has(data[0]))
        throw new Error("Malformed timetable line");
    const [routeId, direction] = data;
    return { routeId, direction };
}

function parsePattern(
    row: unknown,
    routes: Catalog["routeById"],
    platformCount: number,
    dayOffset: number,
): Pattern {
    const [calls, starts, ...line] = Array.isArray(row) ? row : [];
    if (
        !Array.isArray(calls) ||
        calls.length === 0 ||
        calls.length % 3 !== 0 ||
        !calls.every(isCount) ||
        !Array.isArray(starts) ||
        starts.length === 0 ||
        !starts.every((s, i) => isCount(s) && (i === 0 || s > starts[i - 1]))
    )
        throw new Error("Malformed timetable pattern");
    const length = calls.length / 3;
    const pattern: Pattern = {
        ...parseLine(line, routes),
        dayOffset,
        platforms: new Int32Array(length),
        flags: new Uint8Array(length),
        arrivals: new Int32Array(length),
        departures: new Int32Array(length),
        starts: Int32Array.from(
            starts,
            (start: number) => start + dayOffset * DAY_MINUTES * 60,
        ),
    };
    let clock = 0;
    for (let i = 0; i < length; i++) {
        const platform = calls[i * 3] >> 2;
        if (platform >= platformCount)
            throw new Error("Timetable platform out of range");
        pattern.platforms[i] = platform;
        pattern.flags[i] = calls[i * 3] & (PICKUP | DROP_OFF);
        pattern.arrivals[i] = clock += calls[i * 3 + 1];
        pattern.departures[i] = clock += calls[i * 3 + 2];
    }
    if (!isCount(starts[starts.length - 1] + clock + DAY_MINUTES * 60))
        throw new Error("Timetable pattern runs too long");
    return pattern;
}

function findTransfers(platforms: Platform[]): Walk[][] {
    const transfers = platforms.map((_, to): Walk[] => [{ to, seconds: 0 }]);
    function connect(a: number, b: number, meters: number) {
        const seconds = walkSeconds(meters);
        transfers[a].push({ to: b, seconds });
        transfers[b].push({ to: a, seconds });
    }
    const stations = new Map<string, number[]>();
    platforms.forEach((platform, a) => {
        if (!platform.stationId) return;
        const others = stations.get(platform.stationId) ?? [];
        for (const b of others)
            connect(a, b, metersBetween(platform, platforms[b]));
        others.push(a);
        stations.set(platform.stationId, others);
    });
    const northward = platforms
        .map((_, index) => index)
        .sort((a, b) => platforms[a].lat - platforms[b].lat);
    const maxLat = TRANSFER_METERS / METERS_PER_DEGREE;
    northward.forEach((a, position) => {
        for (let next = position + 1; next < northward.length; next++) {
            const b = northward[next];
            if (platforms[b].lat - platforms[a].lat > maxLat) break;
            const station = platforms[a].stationId;
            if (station && station === platforms[b].stationId) continue;
            const meters = metersBetween(platforms[a], platforms[b]);
            if (meters <= TRANSFER_METERS) connect(a, b, meters);
        }
    });
    return transfers;
}

function serviceRuns(catalog: Catalog, day: ServiceDay, window?: TravelWindow) {
    const runs = [{ serviceIds: day.serviceIds, dayOffset: 0 }];
    function addNeighbor(dayOffset: number) {
        const midnight = new Date(`${day.date}T00:00:00Z`);
        midnight.setUTCDate(midnight.getUTCDate() + dayOffset);
        const date = midnight.toISOString().slice(0, 10);
        if (dateProblem(catalog, date)) return;
        const { serviceIds } = scheduledServices(catalog, date);
        runs.push({ serviceIds, dayOffset });
    }
    if (window) {
        if (window.startMinute < LAST_ARRIVAL_MINUTES) addNeighbor(-1);
        if (window.endMinute > DAY_MINUTES) addNeighbor(1);
    }
    return runs;
}

export async function loadTimetable(
    catalog: Catalog,
    day: ServiceDay,
    { signal, window }: { signal?: AbortSignal; window?: TravelWindow } = {},
): Promise<Timetable> {
    const runs = serviceRuns(catalog, day, window);
    const ids = [...new Set(runs.flatMap((run) => run.serviceIds))];
    const [platformRows, ...services] = await Promise.all([
        fetchRows(catalog, signal),
        ...ids.map((id) => fetchRows(catalog, signal, id)),
    ]);
    const platforms = platformRows.map(parsePlatform);
    return {
        date: day.date,
        dropOffIds: new Set(day.stops.map((stop) => stop.id)),
        platforms,
        patterns: runs.flatMap(({ serviceIds, dayOffset }) =>
            serviceIds.flatMap((id) =>
                services[ids.indexOf(id)].map((row) =>
                    parsePattern(
                        row,
                        catalog.routeById,
                        platforms.length,
                        dayOffset,
                    ),
                ),
            ),
        ),
        transfers: findTransfers(platforms),
    };
}

function nextStart(starts: Int32Array, earliest: number): number {
    let low = 0;
    let high = starts.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (starts[middle] < earliest) low = middle + 1;
        else high = middle;
    }
    return low < starts.length ? starts[low] : Infinity;
}

export function reachableStops(
    timetable: Timetable,
    query: ReachQuery,
): Map<string, number> {
    const { dropOffIds, platforms, patterns, transfers } = timetable;
    const departure = query.departureMinutes * 60;
    const deadline = departure + query.hidingMinutes * 60;
    const arrived = new Float64Array(platforms.length).fill(Infinity);
    const boardable = new Float64Array(platforms.length).fill(Infinity);

    platforms.forEach((platform, index) => {
        const meters = metersBetween(query.origin, platform);
        if (meters <= ORIGIN_METERS)
            boardable[index] =
                departure + walkSeconds(meters) + BOARDING_SECONDS;
    });

    const running = patterns.filter(
        ({ starts, arrivals }) =>
            nextStart(starts, departure - arrivals[arrivals.length - 1]) <=
            deadline,
    );
    for (let vehicle = 1; vehicle <= MAX_VEHICLES; vehicle++) {
        for (const pattern of running) {
            let start = Infinity;
            for (let i = 0; i < pattern.platforms.length; i++) {
                const platform = pattern.platforms[i];
                const arrival = start + pattern.arrivals[i];
                if (
                    pattern.flags[i] & DROP_OFF &&
                    arrival <= deadline &&
                    arrival < arrived[platform]
                )
                    arrived[platform] = arrival;
                if (
                    pattern.flags[i] & PICKUP &&
                    boardable[platform] <= deadline
                ) {
                    const earliest =
                        boardable[platform] - pattern.departures[i];
                    if (earliest < start)
                        start = nextStart(pattern.starts, earliest);
                }
            }
        }
        arrived.forEach((arrival, from) => {
            if (arrival === Infinity) return;
            for (const { to, seconds } of transfers[from]) {
                const ready = arrival + seconds + TRANSFER_SECONDS;
                if (ready < boardable[to]) boardable[to] = ready;
            }
        });
    }

    const reachable = new Map<string, number>();
    arrived.forEach((arrival, index) => {
        if (arrival === Infinity) return;
        const { stopId } = platforms[index];
        if (!dropOffIds.has(stopId)) return;
        const elapsed = arrival - departure;
        if (elapsed < (reachable.get(stopId) ?? Infinity))
            reachable.set(stopId, elapsed);
    });
    return reachable;
}
