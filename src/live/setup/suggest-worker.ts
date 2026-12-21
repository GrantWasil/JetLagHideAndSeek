import {
    type Suggestion,
    type SuggestionInput,
    suggestionWindow,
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
        const { input } = data;
        const window =
            input.start.kind === "fixed"
                ? suggestionWindow(
                      input.start.departureMinutes,
                      input.hidingMinutes,
                  )
                : undefined;
        const timetable = await loadTimetable(data.catalog, day, { window });
        reply(suggestStops(input, (q) => reachableStops(timetable, q)));
    } catch {
        reply("unavailable");
    }
};
