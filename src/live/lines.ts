import { z } from "zod";

import {
    type Catalog,
    CATALOG_PATH,
    parseCatalog,
    scheduledServices,
} from "@/live/transit";

const LINES_PATH = "/live/denver-lines.json";
const UNITS_PER_DEGREE = 100_000;
const LOAD_TIMEOUT_MS = 15_000;

export interface LineStop {
    id: string;
    name: string;
    lat: number;
    lng: number;
    pickupOnly: boolean;
}

export interface TransitLine {
    routeId: string;
    paths: [number, number][][];
    stops: LineStop[];
}

const id = z.string().min(1).max(64);
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const serviceIds = z.array(id).min(1);

const pathSchema = z.array(z.number().int()).transform((steps, context) => {
    const path: [number, number][] = [];
    let [y, x] = [0, 0];
    for (let i = 0; i < steps.length; i += 2) {
        y += steps[i];
        x += steps[i + 1];
        path.push([y / UNITS_PER_DEGREE, x / UNITS_PER_DEGREE]);
    }
    const onGlobe = path.every(
        ([lat, lng]) => Math.abs(lat) <= 90 && Math.abs(lng) <= 180,
    );
    if (path.length < 2 || !onGlobe)
        context.addIssue({ code: "custom", message: "not a path" });
    return path;
});

const linesSchema = z.object({
    format: z.literal("denver-lines"),
    schema: z.literal(1),
    feedVersion: z.string(),
    sha256: z.string(),
    lines: z.array(
        z.tuple([
            id,
            z.array(z.tuple([serviceIds, pathSchema])).min(1),
            z.array(
                z.tuple([id, z.string().min(1).max(200), lat, lng, serviceIds]),
            ),
        ]),
    ),
});

function sharedFile<T>(path: string, parse: (raw: unknown) => T) {
    let pending: Promise<T> | undefined;
    async function request() {
        const response = await fetch(path, {
            signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
        });
        if (!response.ok)
            throw new Error(`Could not load ${path} (${response.status})`);
        return parse(await response.json());
    }
    function forget() {
        pending = undefined;
    }
    function load() {
        return (pending ??= request().catch((error: unknown) => {
            forget();
            throw error;
        }));
    }
    return { load, forget };
}

const linesFile = sharedFile(LINES_PATH, (raw) => linesSchema.parse(raw));
const catalogFile = sharedFile(CATALOG_PATH, parseCatalog);

function rejectFiles(message: string): never {
    catalogFile.forget();
    linesFile.forget();
    throw new Error(message);
}

interface LineQuery {
    feedVersion: string;
    date: string;
    routeId: string;
    catalog?: Catalog;
}

/**
 * Null when the line map has no path for the line on that date. Rejects when
 * the files can't load, are broken or don't match the schedule.
 */
export async function findLine({
    feedVersion,
    date,
    routeId,
    catalog: given,
}: LineQuery): Promise<TransitLine | null> {
    const [catalog, file] = await Promise.all([
        given ?? catalogFile.load(),
        linesFile.load(),
    ]);
    if (
        catalog.feedVersion !== feedVersion ||
        file.feedVersion !== feedVersion ||
        file.sha256 !== catalog.source.sha256
    )
        rejectFiles(`The line map does not match schedule ${feedVersion}`);

    const { active } = scheduledServices(catalog, date);
    const runs = (ids: string[]) =>
        ids.some((id) => {
            const service = catalog.services.findIndex((s) => s.id === id);
            if (service < 0)
                rejectFiles(`Line ${routeId} has unknown service ${id}`);
            return active[service];
        });
    const [, paths = [], pickupOnly = []] =
        file.lines.find(([id]) => id === routeId) ?? [];
    const activePaths = paths.filter(([ids]) => runs(ids));
    if (activePaths.length === 0) return null;

    const route = catalog.routes.findIndex(({ id }) => id === routeId);
    const activeSets = catalog.serviceSets.map((set) =>
        set.some((i) => active[i]),
    );
    const stops: LineStop[] = [];
    for (const { id, name, lat, lng, links } of catalog.stops) {
        for (let i = 0; i < links.length; i += 3) {
            if (links[i] !== route || !activeSets[links[i + 2]]) continue;
            stops.push({
                id,
                name,
                lat,
                lng,
                pickupOnly: !activeSets[links[i + 1]],
            });
            break;
        }
    }
    for (const [id, name, lat, lng, services] of pickupOnly) {
        if (runs(services))
            stops.push({ id, name, lat, lng, pickupOnly: true });
    }
    return {
        routeId,
        paths: activePaths.map(([, path]) => path),
        stops,
    };
}

/** Like `findLine`, but also rejects when there is no path. */
export async function loadLine(query: LineQuery): Promise<TransitLine> {
    const line = await findLine(query);
    if (!line)
        throw new Error(`Line ${query.routeId} does not run on ${query.date}`);
    return line;
}
