import type { TeamView } from "@/live/protocol";
import { dayHours } from "@/live/setup/DayFields";

import { dayName } from "./days";
import { answerText } from "./questions";
import { otherTeam, teamName } from "./teams";

export type Notice =
    | {
          kind: "day" | "started" | "locked" | "seeking" | "found";
          seq?: never;
      }
    | { kind: "asked" | "answered"; seq: number };

/** `cleared` names the private work this phone lost with the change. */
export type RoundNotice = Notice & { cleared?: "answer" | "trials" };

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
    if (!sameNotice(latest(before), next)) return next;
    const movedDay = before.plan?.current.key !== after.plan?.current.key;
    return after.phase === "lobby" && movedDay ? { kind: "day" } : null;
}

export function noticeText(notice: RoundNotice, view: TeamView): string {
    const hider = view.role === "hider";
    const hiders = teamName(view.hidingTeam);
    const seekers = teamName(otherTeam(view.hidingTeam));
    const exchange = view.exchanges.find((item) => item.seq === notice.seq);
    const day = view.plan?.current;
    const trialsCleared =
        notice.cleared === "trials" ? " Your saved trials were cleared." : "";
    switch (notice.kind) {
        case "day":
            return day
                ? `The map now shows ${dayName(day.date)}, ${dayHours(day)}.${trialsCleared}`
                : "";
        case "asked":
            return hider
                ? `New question ${notice.seq} from ${seekers}.`
                : `A teammate sent question ${notice.seq} to ${hiders}.`;
        case "answered":
            if (hider) {
                return `A teammate answered question ${notice.seq}.${notice.cleared === "answer" ? " Your unsent answer was cleared." : ""}`;
            }
            return exchange?.reply
                ? `${hiders} answered question ${notice.seq}: ${answerText(exchange.question, exchange.reply.answer)}.`
                : `${hiders} answered question ${notice.seq}.`;
        case "started": {
            const team = hider ? "Your team" : hiders;
            const map = day ? ` The map now shows ${dayName(day.date)}.` : "";
            return `${team} started hiding. The countdown is on.${map}${trialsCleared}`;
        }
        case "locked":
            return "Your team locked its hiding stop.";
        case "seeking":
            return "Seeking has started.";
        case "found":
            return `Round ${view.roundNumber} is over.`;
    }
}
