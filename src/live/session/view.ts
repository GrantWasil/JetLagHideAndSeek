import type { Snapshot } from "@/live/api";
import type { Phase, TeamView } from "@/live/protocol";

export const POLL_MS = 5_000;
export const MAX_RETRY_MS = 60_000;

const PHASE_ORDER: Record<Phase, number> = {
    lobby: 0,
    hiding: 1,
    seeking: 2,
    finished: 3,
};

export function isNewer(current: TeamView, next: TeamView): boolean {
    if (next.revision !== current.revision) {
        return next.revision > current.revision;
    }
    return PHASE_ORDER[next.phase] > PHASE_ORDER[current.phase];
}

export function merge(current: Snapshot | null, next: Snapshot): Snapshot {
    return current === null || isNewer(current.view, next.view)
        ? next
        : current;
}

export function retryDelay(failures: number): number {
    return Math.min(POLL_MS * 2 ** failures, MAX_RETRY_MS);
}

export type ClockSample = { serverNow: number; at: number };

export function serverTime(sample: ClockSample, monotonic: number): number {
    return Math.round(sample.serverNow + (monotonic - sample.at));
}
