import type { TeamView } from "@/live/protocol";

export type Notice =
    | { kind: "started" | "locked" | "seeking" | "found"; seq?: never }
    | { kind: "asked" | "answered"; seq: number };

export function sameNotice(a: Notice | null, b: Notice | null): boolean {
    return a?.kind === b?.kind && a?.seq === b?.seq;
}

function latest(view: TeamView): Notice | null {
    switch (view.phase) {
        case "lobby":
            return null;
        case "hiding":
            return view.role === "hider" && view.lock
                ? { kind: "locked" }
                : { kind: "started" };
        case "seeking": {
            const item = view.exchanges.at(-1);
            if (!item) return { kind: "seeking" };
            return {
                kind: item.reply ? "answered" : "asked",
                seq: item.seq,
            };
        }
        case "finished":
            return { kind: "found" };
    }
}

export function noticeBetween(
    before: TeamView,
    after: TeamView,
): Notice | null {
    if (before.roundNumber !== after.roundNumber) return null;
    const next = latest(after);
    return sameNotice(latest(before), next) ? null : next;
}
