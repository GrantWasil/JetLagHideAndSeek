import type { Listing } from "@/live/directory";
import type { GameState } from "@/live/round";

export type ListingUpdate = Listing & { sequence: number; expiresAt: number };

const FIRST_RETRY_MS = 5_000;
const LAST_RETRY_MS = 10 * 60_000;

/** The sequence rises with every status change, so a late update can be told from a new one. */
export function publicStatus({
    round,
    roundNumber,
}: Pick<GameState, "round" | "roundNumber">): Pick<
    ListingUpdate,
    "status" | "sequence"
> {
    switch (round.stage) {
        case "lobby":
            return {
                status: roundNumber === 1 ? "waiting" : "between",
                sequence: 2 * roundNumber - 2,
            };
        case "active":
            return { status: "playing", sequence: 2 * roundNumber - 1 };
        case "finished":
            return { status: "between", sequence: 2 * roundNumber };
    }
}

export function retryDelay(attempts: number): number {
    return Math.min(FIRST_RETRY_MS * 2 ** attempts, LAST_RETRY_MS);
}
