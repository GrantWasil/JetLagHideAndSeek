import type { Catalog, ServiceDay } from "@/live/transit";

const FOLDER = "/live/times";
const FORMAT = "denver-timetable";
const SCHEMA = 1;
const PICKUP = 1;
const DROP_OFF = 2;

const MAX_VEHICLES = 3;
const ORIGIN_METERS = 450;
const BOARDING_SECONDS = 45;
const TRANSFER_METERS = 300;
const TRANSFER_SECONDS = 90;
const DETOUR = 1.23;
const WALK_METERS_PER_SECOND = 1.25;
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;

type Point = { lat: number; lng: number };
type Platform = Point & { stopId: string };
type Walk = { to: number; seconds: number };

type Pattern = {
    platforms: Int32Array;
    flags: Uint8Array;
    arrivals: Int32Array;
    departures: Int32Array;
    starts: Int32Array;
};

export interface Timetable {
    date: string;
    platforms: Platform[];
    patterns: Pattern[];
    transfers: Walk[][];
}

export interface ReachQuery {
    origin: Point;
    departureMinutes: number;
    hidingMinutes: number;
}

function metersBetween(a: Point, b: Point): number {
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
    const file = (await response.json()) as Record<string, unknown> | null;
    if (
        file?.format !== FORMAT ||
        file.schema !== SCHEMA ||
        file.service !== service
    )
        throw new Error(`${url} is not a timetable this app can read`);
    if (
        file.sha256 !== catalog.source.sha256 ||
        file.feedVersion !== catalog.feedVersion
    )
        throw new Error(`${url} does not match the loaded RTD schedule`);
    const rows = service ? file.patterns : file.platforms;
    if (!Array.isArray(rows) || rows.length === 0)
        throw new Error(`${url} is empty`);
    return rows;
}

function parsePlatform(row: unknown): Platform {
    const [id, lat, lng, station = id] = Array.isArray(row) ? row : [];
    if (
        typeof station !== "string" ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng)
    )
        throw new Error("Malformed timetable platform");
    return { stopId: station, lat, lng };
}

const isCount = (value: unknown): value is number =>
    typeof value === "number" && (value | 0) === value && value >= 0;

function parsePattern(row: unknown, platformCount: number): Pattern {
    const [calls, starts] = Array.isArray(row) ? row : [];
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
        platforms: new Int32Array(length),
        flags: new Uint8Array(length),
        arrivals: new Int32Array(length),
        departures: new Int32Array(length),
        starts: Int32Array.from(starts),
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
    return pattern;
}

function findTransfers(platforms: Platform[]): Walk[][] {
    const transfers = platforms.map((_, to): Walk[] => [{ to, seconds: 0 }]);
    const northward = platforms
        .map((_, index) => index)
        .sort((a, b) => platforms[a].lat - platforms[b].lat);
    const maxLat = TRANSFER_METERS / METERS_PER_DEGREE;
    northward.forEach((a, position) => {
        for (let next = position + 1; next < northward.length; next++) {
            const b = northward[next];
            if (platforms[b].lat - platforms[a].lat > maxLat) break;
            const meters = metersBetween(platforms[a], platforms[b]);
            if (meters > TRANSFER_METERS) continue;
            const seconds = walkSeconds(meters);
            transfers[a].push({ to: b, seconds });
            transfers[b].push({ to: a, seconds });
        }
    });
    return transfers;
}

export async function loadTimetable(
    catalog: Catalog,
    day: ServiceDay,
    signal?: AbortSignal,
): Promise<Timetable> {
    const [platformRows, ...services] = await Promise.all([
        fetchRows(catalog, signal),
        ...day.serviceIds.map((id) => fetchRows(catalog, signal, id)),
    ]);
    const platforms = platformRows.map(parsePlatform);
    return {
        date: day.date,
        platforms,
        patterns: services
            .flat()
            .map((row) => parsePattern(row, platforms.length)),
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
    const { platforms, patterns, transfers } = timetable;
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
        const elapsed = arrival - departure;
        if (elapsed < (reachable.get(stopId) ?? Infinity))
            reachable.set(stopId, elapsed);
    });
    return reachable;
}
