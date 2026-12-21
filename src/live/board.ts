import { z } from "zod";

import { DEFAULT_PLAY_BOUNDARY } from "@/lib/defaultPlayBoundary";
import {
    type Catalog,
    dateProblem,
    isRealDate,
    MAX_STOPS,
    type Mode,
    serviceDay,
    type TransitRoute,
    type TransitStop,
} from "@/live/transit";

export type Size = "small" | "medium";
export type Point = [number, number];
export type Ring = Point[];
export type Band = "below" | "within" | "above";
export type RingProblem =
    | "tooFewPoints"
    | "open"
    | "repeatedPoint"
    | "selfIntersecting";
export type IssueCode =
    | "invalidSetup"
    | "invalidDate"
    | "invalidBoundary"
    | "staleFeed"
    | "dateOutsideFeed"
    | "unknownRoute"
    | "unknownStop"
    | "emptyGame";

export interface Issue {
    code: IssueCode;
    path: string;
    message: string;
}

export const MAX_RING_POINTS = 1000;
export const MAX_ROUTES = 500;
export const MAX_RADIUS_MILES = 10;
export const HIDING_MINUTES = { min: 1, max: 180 } as const;
export const DEFAULT_RADIUS_MILES = 0.25;
export const DEFAULT_HIDING_MINUTES: Record<Size, number> = {
    small: 30,
    medium: 60,
};
export const STARTER_BUS_ROUTE_IDS: Record<Size, string[]> = {
    small: [],
    medium: ["0"],
};
export const SIZE_GUIDANCE: Record<
    Size,
    { areaSqMi: [number, number]; stops: [number, number] }
> = {
    small: { areaSqMi: [10, 100], stops: [30, 100] },
    medium: { areaSqMi: [100, 1000], stops: [100, 500] },
};

export const SMALL_BOUNDARY: Ring = [
    [-104.99260753995219, 39.67318687747224],
    [-104.9374925558541, 39.67530559752213],
    [-104.93251622831022, 39.678064632935325],
    [-104.88637716105286, 39.76898412812428],
    [-104.8870357959847, 39.773080660949695],
    [-104.93812958671936, 39.82823122163993],
    [-104.94298570627166, 39.83004999311305],
    [-105.02944181395749, 39.82706678507063],
    [-105.03161853434857, 39.82664854268975],
    [-105.11393121707951, 39.79646386321753],
    [-105.11710860644709, 39.79304030895382],
    [-105.12533460856477, 39.7377831560505],
    [-105.12267047077404, 39.73358535405801],
    [-104.99584056786438, 39.673822324915655],
    [-104.99260753995219, 39.67318687747224],
];

function defaultRing(): Ring {
    const geometry = DEFAULT_PLAY_BOUNDARY.features[0]?.geometry;
    if (geometry?.type !== "Polygon")
        throw new Error("default boundary is not a polygon");
    return geometry.coordinates[0].map(([lng, lat]) => [lng, lat]);
}

export const MEDIUM_BOUNDARY: Ring = defaultRing();
export const STARTER_BOUNDARIES: Record<Size, Ring> = {
    small: SMALL_BOUNDARY,
    medium: MEDIUM_BOUNDARY,
};

function cross(o: Point, a: Point, b: Point): number {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function within(p: Point, a: Point, b: Point): boolean {
    return (
        Math.min(a[0], b[0]) <= p[0] &&
        p[0] <= Math.max(a[0], b[0]) &&
        Math.min(a[1], b[1]) <= p[1] &&
        p[1] <= Math.max(a[1], b[1])
    );
}

function onEdge(p: Point, a: Point, b: Point): boolean {
    return Math.abs(cross(a, b, p)) <= 1e-12 && within(p, a, b);
}

function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
    const d1 = Math.sign(cross(c, d, a));
    const d2 = Math.sign(cross(c, d, b));
    const d3 = Math.sign(cross(a, b, c));
    const d4 = Math.sign(cross(a, b, d));
    if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    return (
        (d1 === 0 && within(a, c, d)) ||
        (d2 === 0 && within(b, c, d)) ||
        (d3 === 0 && within(c, a, b)) ||
        (d4 === 0 && within(d, a, b))
    );
}

function samePoint(a: Point, b: Point): boolean {
    return a[0] === b[0] && a[1] === b[1];
}

export function ringProblem(ring: readonly Point[]): RingProblem | null {
    if (ring.length < 4) return "tooFewPoints";
    if (!samePoint(ring[0], ring[ring.length - 1])) return "open";
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
        if (samePoint(ring[i], ring[i + 1])) return "repeatedPoint";
    }
    for (let i = 0; i < n; i++) {
        const [a, b] = [ring[i], ring[i + 1]];
        for (let j = i + 1; j < n; j++) {
            const [c, d] = [ring[j], ring[j + 1]];
            if (j === i + 1) {
                if (
                    cross(a, b, d) === 0 &&
                    (within(d, a, b) || within(a, c, d))
                ) {
                    return "selfIntersecting";
                }
            } else if (i === 0 && j === n - 1) {
                if (
                    cross(a, b, c) === 0 &&
                    (within(c, a, b) || within(b, c, d))
                ) {
                    return "selfIntersecting";
                }
            } else if (segmentsMeet(a, b, c, d)) {
                return "selfIntersecting";
            }
        }
    }
    return null;
}

export function ringContains(ring: readonly Point[], point: Point): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [a, b] = [ring[i], ring[j]];
        if (onEdge(point, a, b)) return true;
        if (
            a[1] > point[1] !== b[1] > point[1] &&
            point[0] <
                ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
        ) {
            inside = !inside;
        }
    }
    return inside;
}

const EARTH_RADIUS_M = 6371008.8;
const SQ_M_PER_SQ_MI = 1609.344 ** 2;

export function ringAreaSqMi(ring: readonly Point[]): number {
    const n = ring.length - 1;
    if (n < 3) return 0;
    const rad = Math.PI / 180;
    let total = 0;
    for (let i = 0; i < n; i++) {
        const lower = ring[i];
        const middle = ring[(i + 1) % n];
        const upper = ring[(i + 2) % n];
        total += (upper[0] - lower[0]) * rad * Math.sin(middle[1] * rad);
    }
    return (
        Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2) / SQ_M_PER_SQ_MI
    );
}

const id = z.string().min(1).max(64);
const distinct = (values: string[]) => new Set(values).size === values.length;
const mode = z.enum(["bus", "rail"]);

export const setupSchema = z
    .object({
        feedVersion: z.string().min(1).max(128),
        size: z.enum(["small", "medium"]),
        date: z.string().refine(isRealDate, {
            message: "date must be a real YYYY-MM-DD day",
            params: { code: "invalidDate" },
        }),
        boundary: z
            .array(
                z.tuple([
                    z.number().min(-180).max(180),
                    z.number().min(-90).max(90),
                ]),
            )
            .max(MAX_RING_POINTS)
            .superRefine((ring, ctx) => {
                const problem = ringProblem(ring);
                if (problem) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: `boundary ${problem}`,
                        params: { code: "invalidBoundary", problem },
                    });
                }
            }),
        routeIds: z
            .array(id)
            .max(MAX_ROUTES)
            .refine(distinct, "duplicate route id"),
        excludedStopIds: z
            .array(id)
            .max(MAX_STOPS)
            .refine(distinct, "duplicate excluded stop id"),
        hidingMinutes: z
            .number()
            .int()
            .min(HIDING_MINUTES.min)
            .max(HIDING_MINUTES.max),
        radiusMiles: z.number().positive().max(MAX_RADIUS_MILES),
    })
    .strict();

export type Setup = z.infer<typeof setupSchema>;

const boardStopSchema = z
    .object({
        id,
        name: z.string().min(1).max(200),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        mode,
        direction: z
            .enum(["N", "S", "E", "W", "NE", "NW", "SE", "SW"])
            .optional(),
        routeIds: z.array(id).min(1).max(64),
    })
    .strict();

const boardRouteSchema = z
    .object({
        id,
        code: z.string().min(1).max(32),
        name: z.string().min(1).max(200),
        mode,
        color: z.string().regex(/^([0-9A-F]{6})?$/),
    })
    .strict();

export const boardSchema = z
    .object({
        feedVersion: z.string().min(1).max(128),
        setup: setupSchema,
        stops: z.array(boardStopSchema).min(1).max(MAX_STOPS),
        routes: z.array(boardRouteSchema).min(1).max(MAX_ROUTES),
    })
    .strict()
    .superRefine((board, ctx) => {
        const fail = (message: string) =>
            ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        if (board.feedVersion !== board.setup.feedVersion)
            fail("feed version mismatch");
        const routeIds = board.routes.map((route) => route.id);
        if (!distinct(routeIds)) fail("duplicate route");
        if (!distinct(board.stops.map((stop) => stop.id)))
            fail("duplicate stop");
        const known = new Set(routeIds);
        const excluded = new Set(board.setup.excludedStopIds);
        const ring = board.setup.boundary;
        for (const stop of board.stops) {
            if (stop.routeIds.some((routeId) => !known.has(routeId))) {
                fail(`stop ${stop.id} names an unlisted route`);
            }
            if (excluded.has(stop.id)) fail(`stop ${stop.id} is excluded`);
            if (!ringContains(ring, [stop.lng, stop.lat]))
                fail(`stop ${stop.id} is outside`);
        }
    });

export type BoardStop = TransitStop;
export type BoardRoute = TransitRoute;
export interface Board {
    setup: Setup;
    stops: BoardStop[];
    routes: BoardRoute[];
    feedVersion: string;
}

export function parseBoard(input: unknown): Board {
    return boardSchema.parse(input);
}

export interface Fit {
    areaSqMi: number;
    counts: { total: number; rail: number; bus: number };
    area: Band;
    stops: Band;
    guidance: { areaSqMi: [number, number]; stops: [number, number] };
}

function band(value: number, [low, high]: [number, number]): Band {
    if (value < low) return "below";
    return value > high ? "above" : "within";
}

export function countByMode(stops: readonly { mode: Mode }[]): Fit["counts"] {
    const rail = stops.filter((stop) => stop.mode === "rail").length;
    return { total: stops.length, rail, bus: stops.length - rail };
}

export function computeFit(
    size: Size,
    boundary: readonly Point[],
    stops: readonly { mode: Mode }[],
): Fit {
    const guidance = SIZE_GUIDANCE[size];
    const areaSqMi = ringAreaSqMi(boundary);
    return {
        areaSqMi,
        counts: countByMode(stops),
        area: band(areaSqMi, guidance.areaSqMi),
        stops: band(stops.length, guidance.stops),
        guidance,
    };
}

export function setupIssues(
    catalog: Catalog,
    input: unknown,
): { setup: Setup | null; issues: Issue[] } {
    const parsed = setupSchema.safeParse(input);
    if (!parsed.success) {
        return {
            setup: null,
            issues: parsed.error.issues.map((issue) => {
                const custom =
                    issue.code === z.ZodIssueCode.custom
                        ? issue.params?.code
                        : null;
                return {
                    code:
                        custom === "invalidDate" || custom === "invalidBoundary"
                            ? custom
                            : "invalidSetup",
                    path: issue.path.join("."),
                    message: issue.message,
                };
            }),
        };
    }
    const setup = parsed.data;
    const issues: Issue[] = [];
    if (setup.feedVersion !== catalog.feedVersion) {
        issues.push({
            code: "staleFeed",
            path: "feedVersion",
            message: `setup uses ${setup.feedVersion}, catalog is ${catalog.feedVersion}`,
        });
    }
    if (dateProblem(catalog, setup.date)) {
        issues.push({
            code: "dateOutsideFeed",
            path: "date",
            message: `date must be within ${catalog.validFrom}..${catalog.validTo}`,
        });
    }
    for (const routeId of setup.routeIds) {
        if (!catalog.routeById.has(routeId)) {
            issues.push({
                code: "unknownRoute",
                path: "routeIds",
                message: routeId,
            });
        }
    }
    for (const stopId of setup.excludedStopIds) {
        if (!catalog.stopIds.has(stopId)) {
            issues.push({
                code: "unknownStop",
                path: "excludedStopIds",
                message: stopId,
            });
        }
    }
    return { setup, issues };
}

export interface Preview {
    setup: Setup | null;
    issues: Issue[];
    stops: BoardStop[];
    excludedStops: BoardStop[];
    routes: BoardRoute[];
    inactiveRouteIds: string[];
    fit: Fit | null;
}

function bounds(ring: readonly Point[]) {
    const lngs = ring.map((point) => point[0]);
    const lats = ring.map((point) => point[1]);
    return {
        west: Math.min(...lngs),
        east: Math.max(...lngs),
        south: Math.min(...lats),
        north: Math.max(...lats),
    };
}

export function previewBoard(catalog: Catalog, input: unknown): Preview {
    const { setup, issues } = setupIssues(catalog, input);
    const empty = {
        stops: [],
        excludedStops: [],
        routes: [],
        inactiveRouteIds: [],
        fit: null,
    };
    if (!setup || issues.length > 0) return { setup, issues, ...empty };
    const day = serviceDay(catalog, setup.date);
    const chosen = new Set(setup.routeIds);
    const excludedIds = new Set(setup.excludedStopIds);
    const box = bounds(setup.boundary);
    const stops: BoardStop[] = [];
    const excludedStops: BoardStop[] = [];
    for (const { alightRouteIds, ...stop } of day.stops) {
        if (
            stop.lng < box.west ||
            stop.lng > box.east ||
            stop.lat < box.south ||
            stop.lat > box.north ||
            !alightRouteIds.some((routeId) => chosen.has(routeId)) ||
            !ringContains(setup.boundary, [stop.lng, stop.lat])
        ) {
            continue;
        }
        (excludedIds.has(stop.id) ? excludedStops : stops).push(stop);
    }
    const listed = new Set([
        ...setup.routeIds,
        ...stops.flatMap((stop) => stop.routeIds),
    ]);
    const active = new Set(day.routes.map((route) => route.id));
    if (stops.length === 0) {
        issues.push({
            code: "emptyGame",
            path: "stops",
            message: "no eligible stops",
        });
    }
    return {
        setup,
        issues,
        stops,
        excludedStops,
        routes: catalog.routes.filter((route) => listed.has(route.id)),
        inactiveRouteIds: setup.routeIds.filter(
            (routeId) => !active.has(routeId),
        ),
        fit: computeFit(setup.size, setup.boundary, stops),
    };
}

export function createBoard(
    catalog: Catalog,
    input: unknown,
): { ok: true; board: Board } | { ok: false; issues: Issue[] } {
    const preview = previewBoard(catalog, input);
    if (!preview.setup || preview.issues.length > 0)
        return { ok: false, issues: preview.issues };
    return {
        ok: true,
        board: {
            setup: preview.setup,
            stops: preview.stops,
            routes: preview.routes,
            feedVersion: catalog.feedVersion,
        },
    };
}

export function starterSetup(
    catalog: Catalog,
    size: Size,
    date: string,
): Setup {
    const routes = dateProblem(catalog, date)
        ? catalog.routes
        : serviceDay(catalog, date).routes;
    const bus = STARTER_BUS_ROUTE_IDS[size].filter((routeId) =>
        catalog.routeById.has(routeId),
    );
    return {
        feedVersion: catalog.feedVersion,
        size,
        date,
        boundary: STARTER_BOUNDARIES[size].map(([lng, lat]) => [lng, lat]),
        routeIds: [
            ...routes
                .filter((route) => route.mode === "rail")
                .map((route) => route.id),
            ...bus,
        ],
        excludedStopIds: [],
        hidingMinutes: DEFAULT_HIDING_MINUTES[size],
        radiusMiles: DEFAULT_RADIUS_MILES,
    };
}
