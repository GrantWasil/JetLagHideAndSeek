import { difference, featureCollection, multiPolygon } from "@turf/turf";
import type { MultiPolygon, Position } from "geojson";
import { z } from "zod";

import type { Point, Ring as Boundary } from "./board";
import { clipPath } from "./clip";
import {
    type ANSWER_CODES,
    type LandmarkCategory,
    landmarkCategorySchema,
    MAX_TENTACLE_CHOICES,
    namedPlaceSchema,
} from "./protocol";
import type { TransitStop } from "./transit";

const AREAS_URL = "/live/denver-areas.json";
const LANDMARKS_URL = "/live/denver-landmarks.json";

const BASE_UNCERTAINTY_METERS = 30;
const SAME_PLACE_METERS = 1000;
const EARTH_METERS = 6_371_008.8;
const METERS_PER_DEGREE = (EARTH_METERS * Math.PI) / 180;
const METERS_PER_MILE = 1609.344;
const CHUNK_EDGES = 32;
const MAX_NAME = 80;

export type GeoPoint = { lat: number; lng: number; accuracyMeters?: number };
export type NamedPlace = z.infer<typeof namedPlaceSchema>;
export type Bounds = readonly [
    west: number,
    south: number,
    east: number,
    north: number,
];
export type MatchCode = (typeof ANSWER_CODES.matching)[number];
export type MeasureCode = (typeof ANSWER_CODES.measuring)[number];

export type AreaLevel = "county" | "municipality";
export type Area = { level: AreaLevel; id: string; name: string };
export type AreaMatch =
    | { status: "inside"; area: Area }
    | { status: "border"; candidates: readonly Area[] }
    | { status: "uncovered" };
export type BorderDistance = { miles: number; uncertaintyMiles: number };

type Chunk = { box: Bounds; points: Position[] };
type Ring = { box: Bounds; chunks: Chunk[] };
type Shape = { box: Bounds; rings: Ring[] };
type Region = {
    area: Area;
    box: Bounds;
    shapes: Shape[];
    coordinates: Point[][][];
};
export type AreaSet = {
    readonly attribution: string;
    readonly retrieved: string;
    readonly coverage: Bounds;
    readonly counties: readonly Region[];
    readonly places: readonly Region[];
};

export type Landmark = NamedPlace & { category: LandmarkCategory };
export type LandmarkAttribution = {
    text: string;
    license: string;
    licenseUrl: string;
    copyrightUrl: string;
    notice: string;
    dataUrl: string;
};
export type LandmarkSet = {
    readonly attribution: LandmarkAttribution;
    readonly sourceDate: string;
    readonly bounds: Bounds;
    readonly landmarks: readonly Landmark[];
};
export type NearestLandmark =
    | { status: "found"; miles: number; candidates: readonly Landmark[] }
    | { status: "uncovered" };
export type TentacleChoices =
    | { status: "choices"; choices: NamedPlace[] }
    | { status: "none" }
    | { status: "too-many"; count: number }
    | { status: "uncovered" };

const finite = z.number().finite();
const boundsSchema = z.tuple([finite, finite, finite, finite]);
const ringSchema = z.array(z.tuple([finite, finite])).min(4);

const areasFileSchema = z.object({
    type: z.literal("FeatureCollection"),
    metadata: z.object({
        attribution: z.string().min(1),
        retrieved: z.string().date(),
        coverage: boundsSchema,
    }),
    features: z
        .array(
            z.object({
                type: z.literal("Feature"),
                id: z.string().regex(/^08(\d{3}|\d{5})$/),
                bbox: boundsSchema,
                properties: z.object({
                    level: z.enum(["county", "place"]),
                    name: z
                        .string()
                        .min(1)
                        .max(MAX_NAME - "Uninc. ".length),
                }),
                geometry: z.object({
                    type: z.literal("MultiPolygon"),
                    coordinates: z.array(z.array(ringSchema).min(1)).min(1),
                }),
            }),
        )
        .min(1),
});

const landmarksFileSchema = z.object({
    attribution: z.string().min(1),
    license: z.object({ name: z.string().min(1), url: z.string().url() }),
    copyright: z.string().url(),
    notice: z.string().min(1),
    source: z.object({ timestamp: z.string().datetime() }),
    bounds: boundsSchema,
    landmarks: z.record(
        landmarkCategorySchema,
        z.array(z.tuple([z.string(), finite, finite])),
    ),
});

function once<T>(load: () => Promise<T>): () => Promise<T> {
    let pending: Promise<T> | undefined;
    return () =>
        (pending ??= load().catch((error: unknown) => {
            pending = undefined;
            throw error;
        }));
}

async function fetchJson(url: string): Promise<unknown> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Could not load ${url} (${response.status})`);
    }
    return response.json();
}

export const loadAreas = once(() => fetchJson(AREAS_URL).then(parseAreas));
export const loadLandmarks = once(() =>
    fetchJson(LANDMARKS_URL).then(parseLandmarks),
);

function boxOf(points: Position[]): Bounds {
    let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lng, lat] of points) {
        west = Math.min(west, lng);
        east = Math.max(east, lng);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
    }
    return [west, south, east, north];
}

function chunksOf(points: Position[]): Chunk[] {
    const chunks: Chunk[] = [];
    for (let start = 0; start < points.length - 1; start += CHUNK_EDGES) {
        const slice = points.slice(start, start + CHUNK_EDGES + 1);
        chunks.push({ box: boxOf(slice), points: slice });
    }
    return chunks;
}

function ringOf(points: Position[]): Ring {
    return { box: boxOf(points), chunks: chunksOf(points) };
}

export function parseAreas(raw: unknown): AreaSet {
    const file = areasFileSchema.parse(raw);
    const regions = file.features.map(
        ({ id, bbox, properties, geometry }): Region => ({
            area: {
                level:
                    properties.level === "county" ? "county" : "municipality",
                id,
                name: properties.name,
            },
            box: bbox,
            shapes: geometry.coordinates.map((rings) => ({
                box: boxOf(rings[0]),
                rings: rings.map(ringOf),
            })),
            coordinates: geometry.coordinates,
        }),
    );
    return {
        attribution: file.metadata.attribution,
        retrieved: file.metadata.retrieved,
        coverage: file.metadata.coverage,
        counties: regions.filter(({ area }) => area.level === "county"),
        places: regions.filter(({ area }) => area.level === "municipality"),
    };
}

type Frame = {
    point: GeoPoint;
    meters: number;
    lngMeters: number;
    latSlack: number;
    lngSlack: number;
};

function frameAt(
    point: GeoPoint,
    meters = Math.max(BASE_UNCERTAINTY_METERS, point.accuracyMeters ?? 0),
): Frame {
    const lngMeters = METERS_PER_DEGREE * Math.cos((point.lat * Math.PI) / 180);
    return {
        point,
        meters,
        lngMeters,
        latSlack: meters / METERS_PER_DEGREE,
        lngSlack: meters / lngMeters,
    };
}

function metersToEdge(bounds: Bounds, { point, lngMeters }: Frame): number {
    return Math.min(
        (point.lng - bounds[0]) * lngMeters,
        (bounds[2] - point.lng) * lngMeters,
        (point.lat - bounds[1]) * METERS_PER_DEGREE,
        (bounds[3] - point.lat) * METERS_PER_DEGREE,
    );
}

function nearBox(box: Bounds, { point, latSlack, lngSlack }: Frame): boolean {
    return (
        point.lng >= box[0] - lngSlack &&
        point.lng <= box[2] + lngSlack &&
        point.lat >= box[1] - latSlack &&
        point.lat <= box[3] + latSlack
    );
}

function squaredMetersToBox(box: Bounds, { point, lngMeters }: Frame): number {
    const dx = Math.max(box[0] - point.lng, 0, point.lng - box[2]) * lngMeters;
    const dy =
        Math.max(box[1] - point.lat, 0, point.lat - box[3]) * METERS_PER_DEGREE;
    return dx * dx + dy * dy;
}

function squaredMetersToPath(
    points: Position[],
    { point, lngMeters }: Frame,
): number {
    let nearest = Infinity;
    let ax = (points[0][0] - point.lng) * lngMeters;
    let ay = (points[0][1] - point.lat) * METERS_PER_DEGREE;
    for (let i = 1; i < points.length; i++) {
        const bx = (points[i][0] - point.lng) * lngMeters;
        const by = (points[i][1] - point.lat) * METERS_PER_DEGREE;
        const dx = bx - ax;
        const dy = by - ay;
        const length = dx * dx + dy * dy;
        const t =
            length === 0
                ? 0
                : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length));
        const x = ax + t * dx;
        const y = ay + t * dy;
        nearest = Math.min(nearest, x * x + y * y);
        ax = bx;
        ay = by;
    }
    return nearest;
}

function nearRing(ring: Ring, frame: Frame): boolean {
    return ring.chunks.some(
        (chunk) =>
            nearBox(chunk.box, frame) &&
            squaredMetersToPath(chunk.points, frame) <= frame.meters ** 2,
    );
}

export function borderStops(
    stops: readonly TransitStop[],
    boundary: Position[],
    radiusMiles: number,
): TransitStop[] {
    const ring = ringOf(boundary);
    const radius = radiusMiles * METERS_PER_MILE;
    return stops.filter((stop) => nearRing(ring, frameAt(stop, radius)));
}

function crossesOddly({ chunks }: Ring, { lat, lng }: GeoPoint): boolean {
    let odd = false;
    for (const { box, points } of chunks) {
        if (lat < box[1] || lat > box[3] || lng > box[2]) continue;
        for (let i = 1; i < points.length; i++) {
            const [x0, y0] = points[i - 1];
            const [x1, y1] = points[i];
            if (
                y0 > lat !== y1 > lat &&
                lng < ((x1 - x0) * (lat - y0)) / (y1 - y0) + x0
            ) {
                odd = !odd;
            }
        }
    }
    return odd;
}

function placeIn(region: Region, frame: Frame): "near" | "inside" | "outside" {
    let inside = false;
    for (const shape of region.shapes) {
        if (!nearBox(shape.box, frame)) continue;
        let odd = false;
        for (const ring of shape.rings) {
            if (!nearBox(ring.box, frame)) continue;
            if (nearRing(ring, frame)) return "near";
            if (crossesOddly(ring, frame.point)) odd = !odd;
        }
        inside ||= odd;
    }
    return inside ? "inside" : "outside";
}

function probe(regions: readonly Region[], frame: Frame) {
    const inside: Area[] = [];
    const near: Area[] = [];
    for (const region of regions) {
        if (!nearBox(region.box, frame)) continue;
        const placement = placeIn(region, frame);
        if (placement === "inside") inside.push(region.area);
        if (placement === "near") near.push(region.area);
    }
    return { inside, near };
}

function resolve(inside: Area[], near: Area[]): AreaMatch {
    if (near.length === 0 && inside.length === 1) {
        return { status: "inside", area: inside[0] };
    }
    const candidates = [...inside, ...near];
    return candidates.length === 0
        ? { status: "uncovered" }
        : { status: "border", candidates };
}

function unincorporated(county: Area): Area {
    return {
        level: "municipality",
        id: `uninc-${county.id}`,
        name: `Uninc. ${county.name}`,
    };
}

export function findArea(
    set: AreaSet,
    level: AreaLevel,
    point: GeoPoint,
): AreaMatch {
    const frame = frameAt(point);
    if (!(metersToEdge(set.coverage, frame) >= frame.meters)) {
        return { status: "uncovered" };
    }
    if (level === "municipality") {
        const places = probe(set.places, frame);
        if (places.inside.length > 0) {
            return resolve(places.inside, places.near);
        }
        const county = findArea(set, "county", point);
        if (county.status === "uncovered") return county;
        if (county.status === "inside" && places.near.length === 0) {
            return { status: "inside", area: unincorporated(county.area) };
        }
        const counties =
            county.status === "inside" ? [county.area] : county.candidates;
        return {
            status: "border",
            candidates: [...places.near, ...counties.map(unincorporated)],
        };
    }
    const counties = probe(set.counties, frame);
    return resolve(counties.inside, counties.near);
}

function areaIds(match: AreaMatch): string[] {
    switch (match.status) {
        case "inside":
            return [match.area.id];
        case "border":
            return match.candidates.map(({ id }) => id);
        case "uncovered":
            return [];
    }
}

export function matchArea(
    set: AreaSet,
    level: AreaLevel,
    seeker: GeoPoint,
    hider: GeoPoint,
): MatchCode | undefined {
    const a = findArea(set, level, seeker);
    const b = findArea(set, level, hider);
    if (a.status === "uncovered" || b.status === "uncovered") return undefined;
    if (a.status === "inside" && b.status === "inside") {
        return a.area.id === b.area.id ? "same" : "different";
    }
    const ids = new Set(areaIds(a));
    return areaIds(b).some((id) => ids.has(id)) ? undefined : "different";
}

export type BorderLookup = (
    level: AreaLevel,
    point: GeoPoint,
) => BorderDistance | null | undefined;

type BorderTree = Chunk | { box: Bounds; left: BorderTree; right: BorderTree };

function borderTree(chunks: Chunk[], axis = 0): BorderTree {
    if (chunks.length === 1) return chunks[0];
    const center = ({ box }: Chunk) => (box[axis] + box[axis + 2]) / 2;
    chunks.sort((a, b) => center(a) - center(b));
    const middle = Math.floor(chunks.length / 2);
    const left = borderTree(chunks.slice(0, middle), 1 - axis);
    const right = borderTree(chunks.slice(middle), 1 - axis);
    const a = left.box;
    const b = right.box;
    return {
        box: [
            Math.min(a[0], b[0]),
            Math.min(a[1], b[1]),
            Math.max(a[2], b[2]),
            Math.max(a[3], b[3]),
        ],
        left,
        right,
    };
}

function nearestBorderSquared(
    tree: BorderTree,
    frame: Frame,
    best = Infinity,
): number {
    if ("points" in tree)
        return Math.min(best, squaredMetersToPath(tree.points, frame));
    const { left, right } = tree;
    const leftBound = squaredMetersToBox(left.box, frame);
    const rightBound = squaredMetersToBox(right.box, frame);
    const leftFirst = leftBound <= rightBound;
    if (Math.min(leftBound, rightBound) < best)
        best = nearestBorderSquared(leftFirst ? left : right, frame, best);
    if (Math.max(leftBound, rightBound) < best)
        best = nearestBorderSquared(leftFirst ? right : left, frame, best);
    return best;
}

export function bordersInPlay(set: AreaSet, boundary: Boundary): BorderLookup {
    const [west, south, east, north] = set.coverage;
    const covered = boundary.every(
        ([lng, lat]) =>
            lng >= west && lng <= east && lat >= south && lat <= north,
    );
    const trees: Partial<Record<AreaLevel, BorderTree | null>> = {};
    return (level, point) => {
        const frame = frameAt(point);
        const edge = metersToEdge(set.coverage, frame);
        if (!(edge >= frame.meters)) return undefined;
        const regions = level === "county" ? set.counties : set.places;
        if (trees[level] === undefined) {
            const chunks = regions.flatMap(({ coordinates }) =>
                coordinates
                    .flat()
                    .flatMap((ring) =>
                        clipPath(ring, boundary).flatMap(chunksOf),
                    ),
            );
            trees[level] = chunks.length ? borderTree(chunks) : null;
        }
        const tree = trees[level];
        if (!tree) return covered && regions.length ? null : undefined;
        const nearest = Math.sqrt(nearestBorderSquared(tree, frame));
        if (
            !Number.isFinite(nearest) ||
            (!covered && nearest + 2 * frame.meters > edge)
        )
            return undefined;
        return {
            miles: nearest / METERS_PER_MILE,
            uncertaintyMiles: frame.meters / METERS_PER_MILE,
        };
    };
}

export function measureBorder(
    seeker: BorderDistance,
    hider: BorderDistance,
): MeasureCode | undefined {
    return compareDistances(
        hider.miles - seeker.miles,
        seeker.uncertaintyMiles + hider.uncertaintyMiles,
    );
}

function compareDistances(
    gap: number,
    uncertainty: number,
): MeasureCode | undefined {
    if (!(Math.abs(gap) > uncertainty)) return undefined;
    return gap < 0 ? "closer" : "farther";
}

export function areaGeometry(
    set: AreaSet,
    area: Area,
): MultiPolygon | undefined {
    const regions = area.level === "county" ? set.counties : set.places;
    const region = regions.find((candidate) => candidate.area.id === area.id);
    if (region)
        return { type: "MultiPolygon", coordinates: region.coordinates };
    const county = set.counties.find(
        (candidate) => unincorporated(candidate.area).id === area.id,
    );
    if (area.level !== "municipality" || !county) return undefined;
    const overlapping = set.places.filter(
        ({ box }) =>
            box[0] <= county.box[2] &&
            box[2] >= county.box[0] &&
            box[1] <= county.box[3] &&
            box[3] >= county.box[1],
    );
    const remainder = difference(
        featureCollection([
            multiPolygon(county.coordinates),
            ...overlapping.map(({ coordinates }) => multiPolygon(coordinates)),
        ]),
    );
    if (!remainder) return { type: "MultiPolygon", coordinates: [] };
    const { geometry } = remainder;
    return geometry.type === "MultiPolygon"
        ? geometry
        : { type: "MultiPolygon", coordinates: [geometry.coordinates] };
}

export function parseLandmarks(raw: unknown): LandmarkSet {
    const file = landmarksFileSchema.parse(raw);
    const landmarks = Object.entries(file.landmarks).flatMap(
        ([category, places]) =>
            places.map(([name, lat, lng]) => ({
                ...namedPlaceSchema.parse({ name, lat, lng }),
                category: landmarkCategorySchema.parse(category),
            })),
    );
    return {
        attribution: {
            text: file.attribution,
            license: file.license.name,
            licenseUrl: file.license.url,
            copyrightUrl: file.copyright,
            notice: file.notice,
            dataUrl: LANDMARKS_URL,
        },
        sourceDate: file.source.timestamp,
        bounds: file.bounds,
        landmarks,
    };
}

export function filterLandmarks(
    set: LandmarkSet,
    keep: (landmark: Landmark) => boolean,
): LandmarkSet {
    return { ...set, landmarks: set.landmarks.filter(keep) };
}

function metersBetween(a: GeoPoint, b: GeoPoint): number {
    const toRadians = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toRadians;
    const dLng = (b.lng - a.lng) * toRadians;
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(a.lat * toRadians) *
            Math.cos(b.lat * toRadians) *
            Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

function withDistances(
    set: LandmarkSet,
    category: LandmarkCategory,
    point: GeoPoint,
) {
    return set.landmarks
        .filter((landmark) => landmark.category === category)
        .map((landmark) => ({
            landmark,
            meters: metersBetween(point, landmark),
        }));
}

function nearestWithin(
    set: LandmarkSet,
    category: LandmarkCategory,
    frame: Frame,
) {
    const measured = withDistances(set, category, frame.point);
    const nearest = Math.min(...measured.map(({ meters }) => meters));
    const window = nearest + 2 * frame.meters;
    if (!(window <= metersToEdge(set.bounds, frame))) return undefined;
    return {
        meters: nearest,
        candidates: measured
            .filter(({ meters }) => meters <= window)
            .sort((a, b) => a.meters - b.meters)
            .map(({ landmark }) => landmark),
    };
}

export function nearestLandmark(
    set: LandmarkSet,
    category: LandmarkCategory,
    point: GeoPoint,
): NearestLandmark {
    const nearest = nearestWithin(set, category, frameAt(point));
    return nearest
        ? {
              status: "found",
              miles: nearest.meters / METERS_PER_MILE,
              candidates: nearest.candidates,
          }
        : { status: "uncovered" };
}

function nameKey(name: string): string {
    return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function samePlace(a: NamedPlace, b: NamedPlace): boolean {
    return (
        nameKey(a.name) === nameKey(b.name) &&
        metersBetween(a, b) <= SAME_PLACE_METERS
    );
}

export function matchNearestLandmark(
    set: LandmarkSet,
    category: LandmarkCategory,
    seeker: GeoPoint,
    hider: GeoPoint,
): MatchCode | undefined {
    const a = nearestWithin(set, category, frameAt(seeker));
    const b = nearestWithin(set, category, frameAt(hider));
    if (!a || !b) return undefined;
    const pairs = a.candidates.flatMap((x) => b.candidates.map((y) => [x, y]));
    if (pairs.every(([x, y]) => nameKey(x.name) !== nameKey(y.name))) {
        return "different";
    }
    return pairs.every(([x, y]) => samePlace(x, y)) ? "same" : undefined;
}

export function measureNearestLandmark(
    set: LandmarkSet,
    category: LandmarkCategory,
    seeker: GeoPoint,
    hider: GeoPoint,
): MeasureCode | undefined {
    const seekerFrame = frameAt(seeker);
    const hiderFrame = frameAt(hider);
    const a = nearestWithin(set, category, seekerFrame);
    const b = nearestWithin(set, category, hiderFrame);
    if (!a || !b) return undefined;
    return compareDistances(
        b.meters - a.meters,
        seekerFrame.meters + hiderFrame.meters,
    );
}

function uniqueName(name: string, taken: Set<string>): string {
    let unique = name;
    for (let n = 2; taken.has(unique); n++) {
        const suffix = ` (${n})`;
        unique = `${name.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;
    }
    taken.add(unique);
    return unique;
}

export function tentacleChoices(
    set: LandmarkSet,
    category: LandmarkCategory,
    center: GeoPoint,
    miles: number,
): TentacleChoices {
    const radius = miles * METERS_PER_MILE;
    if (!(metersToEdge(set.bounds, frameAt(center)) >= radius)) {
        return { status: "uncovered" };
    }
    const places: Landmark[] = [];
    for (const { landmark } of withDistances(set, category, center)
        .filter(({ meters }) => meters <= radius)
        .sort((a, b) => a.meters - b.meters)) {
        if (!places.some((place) => samePlace(place, landmark))) {
            places.push(landmark);
        }
    }
    if (places.length === 0) return { status: "none" };
    if (places.length > MAX_TENTACLE_CHOICES) {
        return { status: "too-many", count: places.length };
    }
    const taken = new Set<string>();
    return {
        status: "choices",
        choices: places.map(({ name, lat, lng }) => ({
            name: uniqueName(name, taken),
            lat,
            lng,
        })),
    };
}
