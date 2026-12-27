import { openMove, type TeamView } from "@/live/protocol";
import {
    isLate,
    isPaused,
    scoredRound,
    scoreOf,
    stoppages,
} from "@/live/scoring";

import { pendingExchange } from "./teams";

const SECOND = 1000;

function digits(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const ss = String(s).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function elapsed(ms: number): string {
    return digits(Math.max(0, Math.floor(ms / SECOND)));
}

export function remaining(ms: number): string {
    return digits(Math.max(0, Math.ceil(ms / SECOND)));
}

export interface Clock {
    label: string;
    value: string;
    late: boolean;
}

export function roundClock(
    view: TeamView,
    now: number,
    hidingMinutes: number,
): Clock {
    switch (view.phase) {
        case "lobby":
            return {
                label: "Hiding time",
                value: remaining(hidingMinutes * 60 * SECOND),
                late: false,
            };
        case "hiding": {
            const left = (view.deadline ?? now) - now;
            return left > 0
                ? {
                      label: "Hiding ends in",
                      value: remaining(left),
                      late: false,
                  }
                : { label: "Hiding time is up", value: "0:00", late: true };
        }
        case "seeking": {
            const move = openMove(view);
            if (move) {
                const left = move.deadline - now;
                return {
                    label:
                        left > 0
                            ? "Move ends in"
                            : view.role === "hider" && view.lock
                              ? "Waiting for sync"
                              : "Awaiting new stop",
                    value: remaining(left),
                    late: left <= 0,
                };
            }
            const round = scoredRound(view);
            const pending = pendingExchange(view);
            const paused = isPaused(view.pauses);
            const overdue =
                pending !== undefined && isLate(pending, now, stoppages(view));
            return {
                label: paused
                    ? "Paused"
                    : overdue
                      ? "Answer overdue"
                      : "Seeking for",
                value: elapsed(round ? scoreOf(round, now).active : 0),
                late: paused || overdue,
            };
        }
        case "finished": {
            const round = scoredRound(view);
            const { raw, final } = round
                ? scoreOf(round, now)
                : { raw: 0, final: 0 };
            return {
                label: final === raw ? "Found after" : "Final time",
                value: elapsed(final),
                late: false,
            };
        }
    }
}

const timeFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    hour: "numeric",
    minute: "2-digit",
});

export function clockTime(at: number): string {
    return timeFormat.format(at);
}
