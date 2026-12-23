import { z } from "zod";

export const CATALOG_FORMAT = "rtd-live-catalog";
export const CATALOG_PATH = "/live/denver-transit.json";
export const CATALOG_SCHEMA = 1;
export const MAX_STOPS = 8000;

export type Mode = "bus" | "rail";
export type Direction = "N" | "S" | "E" | "W" | "NE" | "NW" | "SE" | "SW";

export interface TransitRoute {
    id: string;
    code: string;
    name: string;
    mode: Mode;
    color: string;
}

export interface TransitStop {
    id: string;
    name: string;
    lat: number;
    lng: number;
    mode: Mode;
    direction?: Direction;
    routeIds: string[];
}

export interface DayStop extends TransitStop {
    alightRouteIds: string[];
}

export interface ServiceDay {
    date: string;
    serviceIds: string[];
    stops: DayStop[];
    routes: TransitRoute[];
}

interface Service {
    id: string;
    days: string;
    start: string;
    end: string;
    add: ReadonlySet<string>;
    remove: ReadonlySet<string>;
}

interface CatalogStop {
    id: string;
    name: string;
    lat: number;
    lng: number;
    mode: Mode;
    direction?: Direction;
    links: number[];
}

export interface Catalog {
    feedVersion: string;
    validFrom: string;
    validTo: string;
    timezone: string;
    source: { url: string; sha256: string };
    routes: TransitRoute[];
    routeById: ReadonlyMap<string, TransitRoute>;
    stopIds: ReadonlySet<string>;
    services: Service[];
    serviceSets: number[][];
    stops: CatalogStop[];
    currentDay?: ServiceDay;
}

const isoDate = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealDate, "not a calendar date");
const id = z.string().min(1).max(64);
const mode = z.enum(["bus", "rail"]);
const direction = z.enum(["", "N", "S", "E", "W", "NE", "NW", "SE", "SW"]);
const index = z.number().int().nonnegative();

const catalogSchema = z.object({
    format: z.literal(CATALOG_FORMAT),
    schema: z.literal(CATALOG_SCHEMA),
    feedVersion: z.string().min(1).max(128),
    validFrom: isoDate,
    validTo: isoDate,
    timezone: z.string().min(1),
    source: z.object({
        url: z.string().url(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    services: z
        .array(
            z.tuple([
                id,
                z.string().regex(/^[01]{7}$/),
                isoDate,
                isoDate,
                z.array(isoDate),
                z.array(isoDate),
            ]),
        )
        .min(1),
    serviceSets: z.array(z.array(index)).min(1),
    routes: z
        .array(
            z.tuple([
                id,
                z.string().min(1).max(32),
                z.string().min(1).max(200),
                mode,
                z.string().regex(/^([0-9A-F]{6})?$/),
            ]),
        )
        .min(1),
    stops: z
        .array(
            z.tuple([
                id,
                z.string().min(1).max(200),
                z.number().min(-90).max(90),
                z.number().min(-180).max(180),
                mode,
                direction,
                z.array(index).min(3),
            ]),
        )
        .min(1)
        .max(MAX_STOPS),
});

export function isRealDate(value: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const [year, month, day] = [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
    ];
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

function unique(values: string[], what: string): Set<string> {
    const seen = new Set(values);
    if (seen.size !== values.length) throw new Error(`duplicate ${what} id`);
    return seen;
}

export function parseCatalog(input: unknown): Catalog {
    const raw = catalogSchema.parse(input);
    if (raw.validFrom > raw.validTo)
        throw new Error("validFrom is after validTo");
    const services = raw.services.map(([id, days, start, end, add, remove]) => {
        if (start > end) throw new Error(`service ${id} ends before it starts`);
        return {
            id,
            days,
            start,
            end,
            add: new Set(add),
            remove: new Set(remove),
        };
    });
    unique(
        services.map((service) => service.id),
        "service",
    );
    for (const set of raw.serviceSets) {
        if (set.some((i) => i >= services.length))
            throw new Error("service set out of range");
    }
    const routes = raw.routes.map(([id, code, name, mode, color]) => ({
        id,
        code,
        name,
        mode,
        color,
    }));
    unique(
        routes.map((route) => route.id),
        "route",
    );
    const stops = raw.stops.map(
        ([id, name, lat, lng, mode, direction, links]) => {
            if (links.length % 3 !== 0)
                throw new Error(`stop ${id} has partial route links`);
            for (let i = 0; i < links.length; i += 3) {
                if (
                    links[i] >= routes.length ||
                    links[i + 1] >= raw.serviceSets.length ||
                    links[i + 2] >= raw.serviceSets.length
                ) {
                    throw new Error(`stop ${id} links out of range`);
                }
            }
            return {
                id,
                name,
                lat,
                lng,
                mode,
                ...(direction ? { direction } : {}),
                links,
            };
        },
    );
    return {
        feedVersion: raw.feedVersion,
        validFrom: raw.validFrom,
        validTo: raw.validTo,
        timezone: raw.timezone,
        source: raw.source,
        routes,
        routeById: new Map(routes.map((route) => [route.id, route])),
        stopIds: unique(
            stops.map((stop) => stop.id),
            "stop",
        ),
        services,
        serviceSets: raw.serviceSets,
        stops,
    };
}

export type DateProblem = "invalidDate" | "dateOutsideFeed";

export function dateProblem(
    catalog: Catalog,
    date: string,
): DateProblem | null {
    if (!isRealDate(date)) return "invalidDate";
    if (date < catalog.validFrom || date > catalog.validTo)
        return "dateOutsideFeed";
    return null;
}

function runsOn(service: Service, date: string, weekday: number): boolean {
    if (service.remove.has(date)) return false;
    if (service.add.has(date)) return true;
    return (
        service.start <= date &&
        date <= service.end &&
        service.days[weekday] === "1"
    );
}

export function scheduledServices(catalog: Catalog, date: string) {
    const problem = dateProblem(catalog, date);
    if (problem) throw new RangeError(`${problem}: ${date}`);
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    const active = catalog.services.map((service) =>
        runsOn(service, date, weekday),
    );
    const serviceIds = catalog.services
        .filter((_, i) => active[i])
        .map((service) => service.id);
    return { active, serviceIds };
}

/** Like `serviceDay`, but doesn't replace the day the catalog holds. */
export function peekServiceDay(catalog: Catalog, date: string): ServiceDay {
    if (catalog.currentDay?.date === date) return catalog.currentDay;
    const { active, serviceIds } = scheduledServices(catalog, date);
    const setActive = catalog.serviceSets.map((set) =>
        set.some((i) => active[i]),
    );
    const routeIds = new Set<string>();
    const stops: DayStop[] = [];
    for (const { links, ...stop } of catalog.stops) {
        const serving: string[] = [];
        const alighting: string[] = [];
        for (let i = 0; i < links.length; i += 3) {
            const routeId = catalog.routes[links[i]].id;
            if (setActive[links[i + 2]]) serving.push(routeId);
            if (setActive[links[i + 1]]) alighting.push(routeId);
        }
        if (alighting.length === 0) continue;
        for (const routeId of serving) routeIds.add(routeId);
        stops.push({ ...stop, routeIds: serving, alightRouteIds: alighting });
    }
    return {
        date,
        serviceIds,
        stops,
        routes: catalog.routes.filter((route) => routeIds.has(route.id)),
    };
}

export function serviceDay(catalog: Catalog, date: string): ServiceDay {
    return (catalog.currentDay = peekServiceDay(catalog, date));
}

function rank(route: TransitRoute, query: string): number {
    const code = route.code.toLowerCase();
    const name = route.name.toLowerCase();
    if (code === query || route.id.toLowerCase() === query) return 0;
    if (code.startsWith(query)) return 1;
    if (name.startsWith(query) || name.includes(` ${query}`)) return 2;
    if (name.includes(query)) return 3;
    return -1;
}

export function searchRoutes(
    routes: readonly TransitRoute[],
    query: string,
): TransitRoute[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...routes];
    return routes
        .map((route, order) => ({ route, order, rank: rank(route, needle) }))
        .filter((match) => match.rank >= 0)
        .sort((a, b) => a.rank - b.rank || a.order - b.order)
        .map((match) => match.route);
}
