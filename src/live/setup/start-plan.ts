import type { Point, Ring, Size } from "@/live/board";
import type { EditableBorder } from "@/live/setup/border";
import { stopsInside } from "@/live/setup/draft";
import { buildFinalRun } from "@/live/setup/final-run";
import { proposeBorder } from "@/live/setup/propose-border";
import type { Road, RoadSnap } from "@/live/setup/roads";
import {
    type Arrivals,
    type Reach,
    type Suggestion,
    type SuggestionInput,
    suggestStops,
} from "@/live/setup/suggest";
import type { DayStop } from "@/live/transit";

/** Where the first departure can finish, on the game's list or not. */
export interface StartReach {
    rideIds: string[];
    runIds: string[];
}

export interface Proposal<Border = EditableBorder> {
    border: Border;
    /** Stops in reach that the border leaves outside. */
    beyond: number;
    /** Stops added by hand that the border leaves outside. */
    leftOut: number;
}

export interface Found<Border = EditableBorder> extends Suggestion {
    reach?: StartReach;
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

/**
 * Suggests stops for one start. With an `outline`, `input.limit` already
 * leaves room for every added stop, and the picks end up inside a new border.
 */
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
        Record<"rides" | "finishes", Arrivals>
    >();
    const reach: Reach = (query) => {
        let departure = departures.get(query.departureMinutes);
        if (!departure) {
            const byRide = rides(query);
            departure = {
                rides: byRide,
                finishes: finalRun(byRide, query.hidingMinutes),
            };
            departures.set(query.departureMinutes, departure);
        }
        return departure.finishes;
    };

    const spread = suggestStops(input, reach);
    const first = departures.get(spread.samples[0].departureMinutes)!;
    const rideIds = [...first.rides.keys()];
    const runIds = [...first.finishes.keys()].filter(
        (id) => !first.rides.has(id),
    );
    const found = { ...spread, reach: { rideIds, runIds } };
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
    const leftOut = added.length - stopsInside(added, ring).length;
    const reached = dayStops.filter(({ id }) => first.finishes.has(id));
    return {
        ...found,
        ...suggestStops(
            {
                ...input,
                candidates: stopsInside(input.candidates, ring),
                boundary: ring,
                limit: input.limit + leftOut,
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
            beyond: reached.length - stopsInside(reached, ring).length,
            leftOut,
        },
    };
}
