import type { CreateRequest } from "@/live/api";
import { createBoard } from "@/live/board";
import { byDate, createDayBoard } from "@/live/plan";
import type { Review } from "@/live/screen";
import { createReview } from "@/live/session/operations";
import type { Catalog } from "@/live/transit";

/** The review of a new game. Recovery may run before the schedule loads. */
export function reviewRequest(
    { setup, publicName, plan }: CreateRequest,
    catalog?: Catalog,
): Review {
    if (!plan) {
        const result = catalog && createBoard(catalog, setup);
        return createReview(setup, result?.ok ? result.board : undefined);
    }
    const days = [...plan.days].sort(byDate).map((day) => {
        const result =
            catalog && createDayBoard(catalog, setup, day, plan.suggestion);
        const board = result?.ok ? result.board : undefined;
        const count = board?.stops.length ?? day.stopIds?.length;
        return { ...day, board, count };
    });
    return createReview(setup, days[0].board, { publicName, days });
}
