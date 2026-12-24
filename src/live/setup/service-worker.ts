import { buildFinalRun } from "@/live/setup/final-run";
import {
    analyzeService,
    type ServiceQuery,
    type ServiceReport,
} from "@/live/setup/service";
import { loadTimetable } from "@/live/setup/timetable";
import { CATALOG_PATH, parseCatalog, serviceDay } from "@/live/transit";

export type ServiceReply = { report: ServiceReport } | { error: string };

async function measure(query: ServiceQuery): Promise<ServiceReport> {
    const response = await fetch(CATALOG_PATH);
    if (!response.ok)
        throw new Error(`Could not load ${CATALOG_PATH} (${response.status})`);
    const catalog = parseCatalog(await response.json());
    if (query.feedVersion && query.feedVersion !== catalog.feedVersion)
        throw new Error("The RTD schedule changed. Reload the app");
    const day = serviceDay(catalog, query.date);
    const timetable = await loadTimetable(catalog, day, {
        window: {
            startMinute: query.startMinute,
            endMinute: query.endMinute + query.hidingMinutes,
        },
    });
    return analyzeService(
        timetable,
        query.origin
            ? {
                  ...query,
                  origin: query.origin,
                  finalRun: buildFinalRun(day.stops),
              }
            : query,
    );
}

self.onmessage = async ({ data }: MessageEvent<ServiceQuery>) => {
    const reply = (message: ServiceReply) => self.postMessage(message);
    try {
        reply({ report: await measure(data) });
    } catch (error) {
        reply({
            error: error instanceof Error ? error.message : String(error),
        });
    }
};
