export type Coordinate = { lat: number; lng: number };
export type Spot = Coordinate & { miles: number };

export const EARTH_MILES = 6_371_008.8 / 1609.344;
export const METERS_PER_MILE = 1609.344;
export const TIE_MILES = 1e-6;

const RADIANS = Math.PI / 180;

export function distanceMiles(a: Coordinate, b: Coordinate): number {
    const dLat = (b.lat - a.lat) * RADIANS;
    const dLng = (b.lng - a.lng) * RADIANS;
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(a.lat * RADIANS) *
            Math.cos(b.lat * RADIANS) *
            Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type Vector = readonly [number, number, number];

export function unit({ lat, lng }: Coordinate): Vector {
    const cosLat = Math.cos(lat * RADIANS);
    return [
        cosLat * Math.cos(lng * RADIANS),
        cosLat * Math.sin(lng * RADIANS),
        Math.sin(lat * RADIANS),
    ];
}

export function bisector(
    near: Coordinate,
    far: Coordinate,
): (point: Vector) => number {
    const [a, b] = [unit(near), unit(far)];
    const normal = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length === 0) return () => 0;
    const [x, y, z] = normal.map((value) => value / length);
    return ([px, py, pz]) =>
        EARTH_MILES *
        Math.asin(Math.max(-1, Math.min(1, px * x + py * y + pz * z)));
}

export type Nearest<T> = { miles: number; points: T[] };

export interface PointIndex<T extends Coordinate> {
    readonly size: number;
    within(center: Coordinate, miles: number): T[];
    nearest(center: Coordinate): Nearest<T> | undefined;
}

export function pointIndex<T extends Coordinate>(
    points: readonly T[],
): PointIndex<T> {
    const sorted = [...points].sort((a, b) => a.lat - b.lat);
    const lats = Float64Array.from(sorted, (point) => point.lat);
    const firstAtLeast = (lat: number) => {
        let [low, high] = [0, lats.length];
        while (low < high) {
            const middle = (low + high) >> 1;
            if (lats[middle] < lat) low = middle + 1;
            else high = middle;
        }
        return low;
    };
    const within = (center: Coordinate, miles: number) => {
        const band = (miles + TIE_MILES) / EARTH_MILES / RADIANS + 1e-9;
        const found: T[] = [];
        const end = firstAtLeast(center.lat + band);
        for (let i = firstAtLeast(center.lat - band); i < end; i++) {
            if (distanceMiles(center, sorted[i]) <= miles + TIE_MILES) {
                found.push(sorted[i]);
            }
        }
        return found;
    };
    const nearest = (center: Coordinate) => {
        for (let miles = 0.5; miles < 4 * EARTH_MILES * Math.PI; miles *= 2) {
            const found = within(center, miles);
            if (found.length === 0) continue;
            const distances = found.map((point) =>
                distanceMiles(center, point),
            );
            const best = Math.min(...distances);
            return {
                miles: best,
                points: found.filter(
                    (_, i) => distances[i] <= best + TIE_MILES,
                ),
            };
        }
        return undefined;
    };
    return { size: sorted.length, within, nearest };
}
