import type { TeamView } from "@/live/protocol";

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
        case "seeking":
            return {
                label: "Seeking for",
                value: elapsed(now - (view.seekingStartedAt ?? now)),
                late: false,
            };
        case "finished":
            return {
                label: "Found after",
                value: elapsed(
                    (view.finishedAt ?? now) - (view.seekingStartedAt ?? now),
                ),
                late: false,
            };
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
