import type { Ring } from "@/live/board";
import type { DayStop } from "@/live/transit";

const METERS_PER_MILE = 1609.344;
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;
const START_DELAYS = [5, 10, 15];

const DEPARTURES = [
    { from: 9 * 60, step: 73 },
    { from: 13 * 60 + 15, step: 67 },
];
const GOLDEN_RATIO = (Math.sqrt(5) - 1) / 2;
const TRIP_MASK_BITS = 32;
const MAX_HUBS = Math.floor(TRIP_MASK_BITS / DEPARTURES.length);
const HUB_METERS = 350;
const TRANSFER_ROUTE_COUNT = 3;
const TRANSFER_BONUS = 1.25;
const CELLS_PER_RADIUS = 4;
const MIN_RADIUS_METERS = 1;

export type Start =
    | { kind: "varied" }
    | { kind: "fixed"; stop: DayStop; departureMinutes: number };

/** Denver minutes of one date. `endMinute` is the first minute left out. */
export type SuggestHours = { startMinute: number; endMinute: number };

export interface SuggestionInput {
    candidates: readonly DayStop[];
    boundary: Ring;
    radiusMiles: number;
    hidingMinutes: number;
    limit: number;
    start: Start;
    hours?: SuggestHours;
}

type Trip = { origin: DayStop; departureMinutes: number };

export type Sample = Trip & { reachedCount: number };

export interface Suggestion {
    ids: string[];
    reachableCandidateCount: number;
    samples: Sample[];
}

/** Seconds from the departure to each stop that it reaches in time. */
export type Arrivals = ReadonlyMap<string, number>;

export type Reach = (query: {
    origin: { lat: number; lng: number };
    departureMinutes: number;
    hidingMinutes: number;
}) => Arrivals;

type Meters = { x: number; y: number };
type Place = Meters & { stop: DayStop };

type TripMask = number;
type Option = Place & {
    trips: TripMask;
    elapsed: number;
    cells: Cell[];
    uncoveredTripCells: number;
    weight: number;
};
type Cell = { coveredTrips: TripMask; options: Option[] };

function countBits(mask: TripMask): number {
    let count = 0;
    for (let rest = mask; rest !== 0; rest &= rest - 1) count++;
    return count;
}

function projection(boundary: Ring) {
    const lats = boundary.map(([, lat]) => lat);
    const middle = (Math.min(...lats) + Math.max(...lats)) / 2;
    const lngMeters = METERS_PER_DEGREE * Math.cos((middle * Math.PI) / 180);
    return (lng: number, lat: number): Meters => ({
        x: lng * lngMeters,
        y: lat * METERS_PER_DEGREE,
    });
}

function metersBetween(a: Meters, b: Meters): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function nearbyRouteCounts(places: readonly Place[]): number[] {
    const routes = places.map(({ stop }) => new Set(stop.routeIds));
    const northward = places
        .map((_, index) => index)
        .sort((a, b) => places[a].y - places[b].y);
    northward.forEach((a, position) => {
        for (let next = position + 1; next < northward.length; next++) {
            const b = northward[next];
            if (places[b].y - places[a].y > HUB_METERS) break;
            if (metersBetween(places[a], places[b]) > HUB_METERS) continue;
            for (const id of places[b].stop.routeIds) routes[a].add(id);
            for (const id of places[a].stop.routeIds) routes[b].add(id);
        }
    });
    return routes.map((nearby) => nearby.size);
}

function pickHubs(places: readonly Place[], connections: number[]): DayStop[] {
    const strengths = places.map(
        ({ stop }, i) =>
            (connections[i] + 2 + (stop.mode === "rail" ? 2 : 0)) ** 0.6,
    );
    const distances = places.map(() => Number.MAX_SAFE_INTEGER);
    const hubs: DayStop[] = [];
    while (hubs.length < MAX_HUBS) {
        let best = -1;
        let bestScore = 0;
        for (let i = 0; i < places.length; i++) {
            const score = distances[i] * strengths[i];
            if (distances[i] > HUB_METERS && score > bestScore) {
                best = i;
                bestScore = score;
            }
        }
        if (best < 0) break;
        hubs.push(places[best].stop);
        for (let i = 0; i < places.length; i++) {
            distances[i] = Math.min(
                distances[i],
                metersBetween(places[i], places[best]),
            );
        }
    }
    return hubs;
}

export function suggestionWindow(
    departureMinutes: number,
    hidingMinutes: number,
) {
    return {
        startMinute: departureMinutes,
        endMinute: departureMinutes + hidingMinutes + Math.max(...START_DELAYS),
    };
}

export function travelWindow({ start, hours, hidingMinutes }: SuggestionInput) {
    if (start.kind === "fixed")
        return suggestionWindow(
            hours?.startMinute ?? start.departureMinutes,
            hidingMinutes,
        );
    return (
        hours && {
            startMinute: hours.startMinute,
            endMinute: hours.endMinute + hidingMinutes,
        }
    );
}

/**
 * Gives a hub one minute in each half of the hours. Each hub gets its own part
 * of the half, and the offset inside that part varies. Even spacing would meet
 * a 15-minute bus at the same point of its headway on every trip.
 */
function departuresWithin(
    { startMinute, endMinute }: SuggestHours,
    hub: number,
    hubCount: number,
): number[] {
    const middle = Math.ceil((startMinute + endMinute) / 2);
    return [
        { from: startMinute, length: middle - startMinute },
        { from: middle, length: endMinute - middle },
    ]
        .filter(({ length }) => length > 0)
        .map(({ from, length }, half) => {
            const first = Math.floor((hub * length) / hubCount);
            const next = Math.floor(((hub + 1) * length) / hubCount);
            const offset = ((2 * hub + half) * GOLDEN_RATIO) % 1;
            return from + first + Math.floor(offset * (next - first));
        });
}

function sampleTrips(
    { start, hours }: SuggestionInput,
    places: readonly Place[],
    connections: number[],
): Trip[] {
    if (start.kind === "fixed") {
        const departureMinutes = hours?.startMinute ?? start.departureMinutes;
        return [{ origin: start.stop, departureMinutes }];
    }
    const hubs = pickHubs(places, connections);
    if (hours)
        return hubs.flatMap((origin, i) =>
            departuresWithin(hours, i, hubs.length).map((departureMinutes) => ({
                origin,
                departureMinutes,
            })),
        );
    return hubs.flatMap((origin, i) =>
        DEPARTURES.map(({ from, step }) => ({
            origin,
            departureMinutes: from + ((i * step) % 210),
        })),
    );
}

function crossingsAt(border: readonly Meters[], y: number): number[] {
    const crossings: number[] = [];
    for (let i = 1; i < border.length; i++) {
        const [a, b] = [border[i - 1], border[i]];
        if (a.y > y !== b.y > y)
            crossings.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
    }
    return crossings;
}

function layZones(
    options: readonly Option[],
    border: readonly Meters[],
    radius: number,
): void {
    const step = radius / CELLS_PER_RADIUS;
    const rows = new Map<
        number,
        { crossings: number[]; cells: Map<number, Cell | null> }
    >();
    const rowAt = (index: number) => {
        let row = rows.get(index);
        if (!row) {
            row = {
                crossings: crossingsAt(border, index * step),
                cells: new Map(),
            };
            rows.set(index, row);
        }
        return row;
    };
    const newCell = (): Cell => ({ coveredTrips: 0, options: [] });
    function seedCenter({ x, y }: Meters) {
        const column = Math.round(x / step);
        const row = Math.round(y / step);
        const { cells } = rowAt(row);
        if (!cells.has(column)) cells.set(column, newCell());
        return { column, row };
    }
    const centers = options.map(seedCenter);
    options.forEach((option, i) => {
        const { column, row } = centers[i];
        for (let dy = -CELLS_PER_RADIUS; dy <= CELLS_PER_RADIUS; dy++) {
            const { crossings, cells } = rowAt(row + dy);
            for (let dx = -CELLS_PER_RADIUS; dx <= CELLS_PER_RADIUS; dx++) {
                if (Math.hypot(dx, dy) > CELLS_PER_RADIUS) continue;
                let cell = cells.get(column + dx);
                if (cell === undefined) {
                    const x = (column + dx) * step;
                    const east = crossings.filter((at) => at > x).length;
                    cell = east % 2 === 1 ? newCell() : null;
                    cells.set(column + dx, cell);
                }
                if (!cell) continue;
                cell.options.push(option);
                option.cells.push(cell);
            }
        }
    });
}

function pickStops(
    options: readonly Option[],
    limit: number,
    fixedStart: boolean,
): Option[] {
    const tripWeight = (mask: TripMask) =>
        countBits(mask) + (fixedStart ? mask & 1 : 0);
    let unserved: TripMask = 0;
    for (const option of options) {
        if (!fixedStart) unserved |= option.trips;
        option.uncoveredTripCells =
            option.cells.length * tripWeight(option.trips);
    }
    const picked: Option[] = [];
    for (const mode of ["rail", "bus"]) {
        const pool = options.filter(({ stop }) => stop.mode === mode);
        pool.sort(
            (a, b) =>
                countBits(b.trips) - countBits(a.trips) ||
                a.elapsed - b.elapsed,
        );
        while (picked.length < limit && pool.length > 0) {
            let best = 0;
            for (let i = 1; i < pool.length; i++) {
                const a = pool[i];
                const b = pool[best];
                const newStarts = unserved
                    ? countBits(a.trips & unserved) -
                      countBits(b.trips & unserved)
                    : 0;
                if (
                    newStarts > 0 ||
                    (newStarts === 0 &&
                        a.uncoveredTripCells * a.weight >
                            b.uncoveredTripCells * b.weight)
                )
                    best = i;
            }
            const [choice] = pool.splice(best, 1);
            unserved &= ~choice.trips;
            picked.push(choice);
            for (const cell of choice.cells) {
                const newTrips = choice.trips & ~cell.coveredTrips;
                if (newTrips === 0) continue;
                cell.coveredTrips |= newTrips;
                for (const option of cell.options)
                    option.uncoveredTripCells -= tripWeight(
                        option.trips & newTrips,
                    );
            }
        }
    }
    return picked;
}

export function suggestStops(input: SuggestionInput, reach: Reach): Suggestion {
    const { boundary, hidingMinutes, limit, start, hours } = input;
    const project = projection(boundary);
    const places = input.candidates
        .map((stop) => ({ stop, ...project(stop.lng, stop.lat) }))
        .sort((a, b) => (a.stop.id < b.stop.id ? -1 : 1));
    const connections =
        start.kind === "varied" ? nearbyRouteCounts(places) : [];
    const trips = sampleTrips(input, places, connections);
    const options: Option[] = places.map((place, i) => ({
        ...place,
        trips: 0,
        elapsed: 0,
        cells: [],
        uncoveredTripCells: 0,
        weight: connections[i] >= TRANSFER_ROUTE_COUNT ? TRANSFER_BONUS : 1,
    }));
    function measure(
        { origin, departureMinutes }: Trip,
        index: number,
        candidates: Option[],
    ) {
        const arrivals = reach({
            origin: { lat: origin.lat, lng: origin.lng },
            departureMinutes,
            hidingMinutes,
        });
        for (const option of candidates) {
            const elapsed = arrivals.get(option.stop.id);
            if (elapsed === undefined) continue;
            option.trips |= 1 << index;
            option.elapsed += elapsed;
        }
    }
    trips.forEach((trip, i) => measure(trip, i, options));

    const reachable = options.filter((option) => option.trips !== 0);
    if (start.kind === "fixed" && reachable.length > limit) {
        for (const [i, delay] of START_DELAYS.entries()) {
            const departureMinutes = trips[0].departureMinutes + delay;
            if (hours && departureMinutes >= hours.endMinute) break;
            measure({ origin: start.stop, departureMinutes }, i + 1, reachable);
        }
    }
    layZones(
        reachable,
        boundary.map(([lng, lat]) => project(lng, lat)),
        Math.max(input.radiusMiles * METERS_PER_MILE, MIN_RADIUS_METERS),
    );
    const picked = pickStops(reachable, limit, start.kind === "fixed");
    return {
        ids: picked.map((option) => option.stop.id),
        reachableCandidateCount: reachable.length,
        samples: trips.map((trip, i) => ({
            ...trip,
            reachedCount: picked.filter((option) => option.trips & (1 << i))
                .length,
        })),
    };
}
