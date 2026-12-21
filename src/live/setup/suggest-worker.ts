import {
    type Suggestion,
    type SuggestionInput,
    suggestStops,
} from "@/live/setup/suggest";
import { loadTimetable, reachableStops } from "@/live/setup/timetable";
import { type Catalog, serviceDay } from "@/live/transit";

export interface SuggestRequest {
    catalog: Catalog;
    date: string;
    input: SuggestionInput;
}

export type SuggestReply = Suggestion | "unavailable";

self.onmessage = async ({ data }: MessageEvent<SuggestRequest>) => {
    const reply = (message: SuggestReply) => self.postMessage(message);
    try {
        const day = serviceDay(data.catalog, data.date);
        const timetable = await loadTimetable(data.catalog, day);
        reply(suggestStops(data.input, (q) => reachableStops(timetable, q)));
    } catch {
        reply("unavailable");
    }
};
