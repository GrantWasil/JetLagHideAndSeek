import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
    vi,
} from "vitest";

import { MEDIUM_BOUNDARY } from "@/live/board";
import { reachAt, type ServiceQuery } from "@/live/setup/service";
import { requestService } from "@/live/setup/service-request";

const readPublic = (path: string) =>
    readFileSync(
        new URL("../public-live", import.meta.url).pathname + path,
        "utf8",
    );

const QUERY: ServiceQuery = {
    date: "2026-12-26",
    startMinute: 600,
    endMinute: 620,
    boundary: MEDIUM_BOUNDARY,
    hidingMinutes: 60,
    stopIds: ["34237", "nowhere"],
    origin: { lat: 39.752692, lng: -105.001618 },
};

class PageWorker {
    static created: PageWorker[] = [];
    static start: (worker: PageWorker, query: unknown) => void;
    static run(this: void, worker: PageWorker, query: unknown) {
        scope.postMessage = (data) => {
            if (!worker.terminated)
                worker.onmessage?.({ data: structuredClone(data) });
        };
        scope.onmessage?.({ data: structuredClone(query) });
    }

    terminated = false;
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: unknown) => void;
    onmessageerror?: (event: unknown) => void;

    constructor(readonly url: URL) {
        PageWorker.created.push(this);
    }
    postMessage(query: unknown) {
        PageWorker.start(this, query);
    }
    terminate() {
        this.terminated = true;
    }
}

const scope: {
    onmessage?: (event: { data: unknown }) => void;
    postMessage?: (data: unknown) => void;
} = {};

let respond: (url: string) => Response;

beforeAll(async () => {
    vi.stubGlobal("self", scope);
    await import("@/live/setup/service-worker");
});

beforeEach(() => {
    PageWorker.created = [];
    PageWorker.start = PageWorker.run;
    respond = (url) => new Response(readPublic(url));
    vi.stubGlobal("Worker", PageWorker);
    vi.stubGlobal("fetch", async (url: string) => respond(url));
});

afterEach(() => {
    vi.useRealTimers();
});

const request = (change: Partial<ServiceQuery> = {}, signal?: AbortSignal) =>
    requestService(
        { ...QUERY, ...change },
        signal ?? new AbortController().signal,
    );

describe("requestService", () => {
    test("measures the published lines", async () => {
        const { lines, rides, withRuns } = await request({ origin: undefined });
        expect(lines.find(({ routeId }) => routeId === "103W")).toMatchObject({
            longestMinutes: 20,
        });
        expect(rides).toBeUndefined();
        expect(withRuns).toBeUndefined();
    });

    test("measures reach in a worker and then stops it", async () => {
        const { lines, rides, withRuns } = await request();
        expect(lines).toEqual([]);
        expect(rides).toMatchObject({
            startMinute: 600,
            stopIds: ["34237", "nowhere"],
            hits: new Uint16Array([20, 0]),
            counts: new Uint16Array(20).fill(1),
        });
        expect(withRuns).toEqual(rides);
        if (!rides) throw new Error("The report has no ride profile");
        expect(reachAt(rides, 619)).toEqual({
            departureMinutes: 619,
            reachedIds: ["34237"],
        });
        expect(PageWorker.created).toHaveLength(1);
        const [worker] = PageWorker.created;
        expect(fileURLToPath(worker.url)).toMatch(
            /src\/live\/setup\/service-worker\.ts$/,
        );
        expect(worker.terminated).toBe(true);
    });

    test("loads the neighboring dates that the hours and hiding time touch", async () => {
        const services = async (startMinute: number, endMinute: number) => {
            const urls: string[] = [];
            respond = (url) => {
                urls.push(url);
                return new Response(readPublic(url));
            };
            await request({ startMinute, endMinute, stopIds: [] });
            return urls
                .flatMap((url) => /service-(.*)\.json$/.exec(url)?.[1] ?? [])
                .sort();
        };
        expect(await services(600, 620)).toEqual(["SA"]);
        expect(await services(0, 20)).toEqual(["SA", "SU"]);
        expect(await services(1370, 1381)).toEqual(["SA", "SU"]);
        expect(await services(1370, 1380)).toEqual(["SA"]);
    });

    test("accepts the game's schedule version and refuses another", async () => {
        const { feedVersion } = JSON.parse(
            readPublic("/live/denver-transit.json"),
        );
        await expect(request({ feedVersion })).resolves.toBeDefined();
        await expect(request({ feedVersion: "older" })).rejects.toThrow(
            /schedule changed/,
        );
        expect(PageWorker.created.every((w) => w.terminated)).toBe(true);
    });

    test.each<
        [string, RegExp, Partial<ServiceQuery>, (url: string) => Response]
    >([
        [
            "the stop catalog fails to load",
            /503/,
            {},
            () => new Response("", { status: 503 }),
        ],
        [
            "the timetable has no lines",
            /line and direction/,
            { origin: undefined },
            (url) => {
                const file = JSON.parse(readPublic(url));
                if (url.includes("service-"))
                    for (const row of file.patterns) row.splice(2);
                return Response.json(file);
            },
        ],
        [
            "the date is outside the schedule",
            /dateOutsideFeed/,
            { date: "2030-01-01" },
            (url) => new Response(readPublic(url)),
        ],
    ])(
        "reports why and stops the worker when %s",
        async (_, reason, change, reply) => {
            respond = reply;
            await expect(request(change)).rejects.toThrow(reason);
            expect(PageWorker.created[0].terminated).toBe(true);
        },
    );

    test("stops the worker at once when aborted", async () => {
        PageWorker.start = () => {};
        const controller = new AbortController();
        const pending = request({}, controller.signal);
        expect(PageWorker.created[0].terminated).toBe(false);
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(PageWorker.created[0].terminated).toBe(true);
    });

    test("starts no worker for a request that is already aborted", async () => {
        await expect(request({}, AbortSignal.abort())).rejects.toMatchObject({
            name: "AbortError",
        });
        expect(PageWorker.created).toHaveLength(0);
    });

    test.each(["onerror", "onmessageerror"] as const)(
        "fails and stops the worker on %s",
        async (event) => {
            PageWorker.start = (worker) => worker[event]?.({});
            await expect(request()).rejects.toThrow(Error);
            expect(PageWorker.created[0].terminated).toBe(true);
        },
    );

    test("gives up on a worker that never answers", async () => {
        vi.useFakeTimers();
        PageWorker.start = () => {};
        const failure = request().catch((error) => error);
        await vi.advanceTimersByTimeAsync(29_999);
        expect(PageWorker.created[0].terminated).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await failure).toBeInstanceOf(Error);
        expect(PageWorker.created[0].terminated).toBe(true);
    });
});
