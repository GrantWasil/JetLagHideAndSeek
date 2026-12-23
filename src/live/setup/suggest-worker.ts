import type { Road } from "@/live/setup/roads";
import {
    type Found,
    type Outline,
    type PostedBorder,
    suggestFromStart,
} from "@/live/setup/start-plan";
import {
    type Reach,
    type SuggestionInput,
    suggestStops,
    travelWindow,
} from "@/live/setup/suggest";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { type Catalog, serviceDay } from "@/live/transit";

export interface SuggestRequest {
    catalog: Catalog;
    date: string;
    input: SuggestionInput;
    /** Asks for a new border around the stops as well. */
    outline?: Outline;
}

export type SuggestMessage = SuggestRequest & { roads?: readonly Road[] };

export type SuggestReply = Found<PostedBorder> | "unavailable";

self.onmessage = async ({ data }: MessageEvent<SuggestMessage>) => {
    const reply = (message: SuggestReply) => self.postMessage(message);
    try {
        const day = serviceDay(data.catalog, data.date);
        const { input, outline, roads = [] } = data;
        const window = travelWindow(input);
        const timetable = await loadTimetable(data.catalog, day, { window });
        const rides: Reach = (query) => reachableStops(timetable, query);
        reply(
            input.start.kind === "varied"
                ? suggestStops(input, rides)
                : suggestFromStart(
                      input,
                      day.stops,
                      rides,
                      outline && { ...outline, roads },
                  ),
        );
    } catch {
        reply("unavailable");
    }
};
