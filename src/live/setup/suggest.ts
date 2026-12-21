import type { Ring } from "@/live/board";
import type { DayStop } from "@/live/transit";

const METERS_PER_MILE = 1609.344;
const METERS_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;
const MAX_HUBS = 16;
const HUB_METERS = 350;
const CELLS_PER_RADIUS = 4;
const MIN_RADIUS_METERS = 1;

export type Start =
    | { kind: "varied" }
    | { kind: "fixed"; stop: DayStop; departureMinutes: number };

export interface SuggestionInput {
    /** Stops the hider may use. The travel network can be larger. */
    candidates: readonly DayStop[];
    boundary: Ring;
    radiusMiles: number;
    hidingMinutes: number;
    limit: number;
    start: Start;
}

export interface Suggestion {
    /** Rail stops first, then buses, each with the most useful first. */
    ids: string[];
    /** Candidates that at least one sampled trip reaches, before the limit. */
    reachableCount: number;
    startCount: number;
    sampleCount: number;
    /** The fewest and most suggested stops that any one sampled trip reaches. */
    minReachable: number;
    maxReachable: number;
}

type Reach = (query: {
    origin: { lat: number; lng: number };
    departureMinutes: number;
    hidingMinutes: number;
}) => ReadonlyMap<string, number>;

type Trip = { origin: DayStop; departureMinutes: number };
type Meters = { x: number; y: number };
type Place = Meters & { stop: DayStop };

/** Sets of trips are 32-bit masks, with one bit for each sampled trip. */
type Option = Place & {
    trips: number;
    tripCount: number;
    elapsed: number;
    cells: Cell[];
    /** Cells this stop would newly cover, summed over the trips that reach it. */
    gain: number;
};
type Cell = { coveredTrips: number; options: Option[] };

function countBits(mask: number): number {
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

function connectionStrengths(places: readonly Place[]): number[] {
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
    return places.map(
        ({ stop }, index) =>
            (routes[index].size + 2 + (stop.mode === "rail" ? 2 : 0)) ** 0.6,
    );
}

function pickHubs(places: readonly Place[]): DayStop[] {
    const strengths = connectionStrengths(places);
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

function sampleTrips(start: Start, places: readonly Place[]): Trip[] {
    if (start.kind === "fixed") {
        return [
            { origin: start.stop, departureMinutes: start.departureMinutes },
        ];
    }
    return pickHubs(places).flatMap((origin, i) => [
        { origin, departureMinutes: 9 * 60 + ((i * 73) % 210) },
        { origin, departureMinutes: 13 * 60 + 15 + ((i * 67) % 210) },
    ]);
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

/**
 * Lays each zone on a shared grid, centered on the cell that holds its stop, so
 * zones of the same size count the same cells. That center cell counts even
 * when a border thinner than a cell misses its middle.
 */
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
    const centers = options.map(({ x, y }) => ({
        column: Math.round(x / step),
        row: Math.round(y / step),
    }));
    for (const { column, row } of centers) {
        const { cells } = rowAt(row);
        if (!cells.has(column)) cells.set(column, newCell());
    }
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
        option.gain = option.cells.length * option.tripCount;
    });
}

/** Expects better options first, because the earliest wins a tied gain. */
function pickStops(options: readonly Option[], limit: number): Option[] {
    const picked: Option[] = [];
    for (const mode of ["rail", "bus"]) {
        const pool = options.filter(({ stop }) => stop.mode === mode);
        while (picked.length < limit && pool.length > 0) {
            let best = 0;
            for (let i = 1; i < pool.length; i++) {
                if (pool[i].gain > pool[best].gain) best = i;
            }
            const [choice] = pool.splice(best, 1);
            picked.push(choice);
            for (const cell of choice.cells) {
                const newTrips = choice.trips & ~cell.coveredTrips;
                if (newTrips === 0) continue;
                cell.coveredTrips |= newTrips;
                for (const option of cell.options)
                    option.gain -= countBits(option.trips & newTrips);
            }
        }
    }
    return picked;
}

export function suggestStops(input: SuggestionInput, reach: Reach): Suggestion {
    const { boundary, hidingMinutes, limit, start } = input;
    const project = projection(boundary);
    const options = input.candidates
        .map(
            (stop): Option => ({
                stop,
                ...project(stop.lng, stop.lat),
                trips: 0,
                tripCount: 0,
                elapsed: 0,
                cells: [],
                gain: 0,
            }),
        )
        .sort((a, b) => (a.stop.id < b.stop.id ? -1 : 1));

    const trips = sampleTrips(start, options);
    trips.forEach(({ origin, departureMinutes }, i) => {
        const arrivals = reach({
            origin: { lat: origin.lat, lng: origin.lng },
            departureMinutes,
            hidingMinutes,
        });
        for (const option of options) {
            const elapsed = arrivals.get(option.stop.id);
            if (elapsed === undefined) continue;
            option.trips |= 1 << i;
            option.tripCount++;
            option.elapsed += elapsed;
        }
    });

    const reachable = options
        .filter((option) => option.tripCount > 0)
        .sort((a, b) => b.tripCount - a.tripCount || a.elapsed - b.elapsed);
    layZones(
        reachable,
        boundary.map(([lng, lat]) => project(lng, lat)),
        Math.max(input.radiusMiles * METERS_PER_MILE, MIN_RADIUS_METERS),
    );
    const picked = pickStops(reachable, limit);
    const perTrip = trips.map(
        (_, i) => picked.filter((option) => option.trips & (1 << i)).length,
    );
    return {
        ids: picked.map((option) => option.stop.id),
        reachableCount: reachable.length,
        startCount: new Set(trips.map((trip) => trip.origin)).size,
        sampleCount: trips.length,
        minReachable: perTrip.length > 0 ? Math.min(...perTrip) : 0,
        maxReachable: Math.max(0, ...perTrip),
    };
}
