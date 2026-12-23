import type { Point, Ring, Size } from "@/live/board";
import type { EditableBorder } from "@/live/setup/border";
import { stopsInside } from "@/live/setup/draft";
import { buildFinalRun } from "@/live/setup/final-run";
import { proposeBorder } from "@/live/setup/propose-border";
import type { Road, RoadSnap } from "@/live/setup/roads";
import {
    type ElapsedSecondsByStop,
    type Reach,
    type Suggestion,
    type SuggestionInput,
    suggestStops,
} from "@/live/setup/suggest";
import type { DayStop } from "@/live/transit";

export interface NetworkReachAtDeparture {
    rideIds: string[];
    runOnlyIds: string[];
}

export interface Proposal<Border = EditableBorder> {
    border: Border;
    reachableOutside: number;
    addedOutside: number;
}

export interface Found<Border = EditableBorder> extends Suggestion {
    reach?: NetworkReachAtDeparture;
    proposal?: Proposal<Border>;
}

export interface Outline {
    size: Size;
    added: readonly DayStop[];
}

/** A message copies its roads, so a posted border names them by index. */
export interface PostedBorder {
    ring: Ring;
    corners: {
        at: Point;
        roads: (Omit<RoadSnap, "road"> & { road: number })[];
    }[];
}

export function suggestFromStart(
    input: SuggestionInput,
    dayStops: readonly DayStop[],
    rides: Reach,
    outline?: Outline & { roads: readonly Road[] },
): Found<PostedBorder> {
    const { start } = input;
    if (start.kind !== "fixed") throw new Error("expected one start");
    const finalRun = buildFinalRun(dayStops);
    const departures = new Map<
        number,
        Record<"rides" | "runOnly" | "finishes", ElapsedSecondsByStop>
    >();
    const reach: Reach = (query) => {
        let departure = departures.get(query.departureMinutes);
        if (!departure) {
            const byRide = rides(query);
            const runOnly = finalRun(byRide, query.hidingMinutes);
            departure = {
                rides: byRide,
                runOnly,
                finishes: new Map([...byRide, ...runOnly]),
            };
            departures.set(query.departureMinutes, departure);
        }
        return departure.finishes;
    };

    const reserved = outline?.added.length ?? 0;
    const spread = suggestStops(
        { ...input, limit: input.limit - reserved },
        reach,
    );
    const first = departures.get(spread.samples[0].departureMinutes)!;
    const rideIds = [...first.rides.keys()];
    const runOnlyIds = [...first.runOnly.keys()];
    const found = { ...spread, reach: { rideIds, runOnlyIds } };
    if (!outline) return found;

    const { size, added, roads } = outline;
    const picked = new Set(spread.ids);
    const border = proposeBorder({
        size,
        start: start.stop,
        stops: [
            ...input.candidates.filter(({ id }) => picked.has(id)),
            ...added,
        ],
        radiusMiles: input.radiusMiles,
        roads,
    });
    if (!border) return found;
    const { ring, corners } = border;
    const addedInside = stopsInside(added, ring).length;
    const reached = dayStops.filter(({ id }) => first.finishes.has(id));
    return {
        ...found,
        ...suggestStops(
            {
                ...input,
                candidates: stopsInside(input.candidates, ring),
                boundary: ring,
                limit: input.limit - addedInside,
            },
            reach,
        ),
        proposal: {
            border: {
                ring,
                corners: corners.map((corner) => ({
                    at: corner.at,
                    roads: corner.roads.map(({ road, ...snap }) => ({
                        ...snap,
                        road: roads.indexOf(road),
                    })),
                })),
            },
            reachableOutside:
                reached.length - stopsInside(reached, ring).length,
            addedOutside: added.length - addedInside,
        },
    };
}
