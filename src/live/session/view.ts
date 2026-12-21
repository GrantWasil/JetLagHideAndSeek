import type { Snapshot } from "@/live/api";
import type { Phase, TeamId, TeamView } from "@/live/protocol";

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

export function teamName(team: TeamId): string {
    return team === "a" ? "Team A" : "Team B";
}

const otherTeam = (team: TeamId): TeamId => (team === "a" ? "b" : "a");

export function arrival(before: TeamView, after: TeamView): string | null {
    if (!isNewer(before, after)) return null;
    const hiders = teamName(after.hidingTeam);
    const seekers = teamName(otherTeam(after.hidingTeam));
    if (after.roundNumber !== before.roundNumber) {
        return `Round ${after.roundNumber} is set up. ${hiders} hides next.`;
    }
    if (after.phase === "finished" && before.phase !== "finished") {
        return `${seekers} found ${hiders}. Round ${after.roundNumber} is over.`;
    }
    const messages: string[] = [];
    if (after.phase !== before.phase) {
        messages.push(
            after.phase !== "hiding"
                ? `Hiding time is over. ${seekers} can ask questions now.`
                : after.role === "hider"
                  ? "Your team started hiding. The countdown is on."
                  : `${hiders} started hiding. The countdown is on.`,
        );
    }
    const asked = after.exchanges.slice(before.exchanges.length).at(-1);
    if (asked) {
        messages.push(
            after.role === "hider"
                ? `New question ${asked.seq} from ${seekers}.`
                : `Your team asked question ${asked.seq}.`,
        );
    }
    const answered = after.exchanges.find(
        (exchange, i) => exchange.reply && !before.exchanges[i]?.reply,
    );
    if (answered) {
        messages.push(
            after.role === "seeker"
                ? `${hiders} answered question ${answered.seq}.`
                : `Your team answered question ${answered.seq}.`,
        );
    }
    if (
        after.role === "hider" &&
        before.role === "hider" &&
        after.lock &&
        !before.lock
    ) {
        messages.push("Your team locked its hiding stop.");
    }
    return messages.length ? messages.join(" ") : null;
}
