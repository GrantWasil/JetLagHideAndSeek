import type { ExchangeRecord, TeamId, TeamView } from "@/live/protocol";

export function teamName(team: TeamId): string {
    return team === "a" ? "Team A" : "Team B";
}

export function otherTeam(team: TeamId): TeamId {
    return team === "a" ? "b" : "a";
}

export function pendingExchange(view: TeamView): ExchangeRecord | undefined {
    if (view.phase !== "seeking") return undefined;
    const last = view.exchanges.at(-1);
    return last && !last.reply ? last : undefined;
}

export function lastAnswered(view: TeamView): ExchangeRecord | undefined {
    for (let i = view.exchanges.length - 1; i >= 0; i--) {
        if (view.exchanges[i].reply) return view.exchanges[i];
    }
    return undefined;
}
