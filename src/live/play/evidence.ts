import type { Analysis, Evidence } from "@/live/analysis";
import type { ExchangeRecord, MoveRecord, TeamView } from "@/live/protocol";

import { confirmedEvidence } from "./questions";

type RoundZone = Pick<TeamView, "exchanges" | "moves" | "zoneSizes">;

const NONE: ReadonlySet<number> = new Set();

export function openMove(view: TeamView): MoveRecord | undefined {
    const last = view.moves?.at(-1);
    return last && last.endedAt === undefined ? last : undefined;
}

export function zoneMiles(
    { zoneSizes }: RoundZone,
    fullMiles: number,
    seq = Infinity,
): number {
    return (
        zoneSizes?.findLast(({ lastSeq }) => seq > lastSeq)?.radiusMiles ??
        fullMiles
    );
}

/** Questions asked about the zone the hiders use now, not one they left. */
export function currentExchanges({
    exchanges,
    moves,
}: RoundZone): readonly ExchangeRecord[] {
    const lastSeq = moves?.at(-1)?.lastSeq ?? 0;
    return lastSeq === 0
        ? exchanges
        : exchanges.filter(({ seq }) => seq > lastSeq);
}

/**
 * Each answer keeps the zone size from when its question was asked. A zone that
 * shrank later must not rule out places the hiders could have answered from.
 */
export function roundEvidence(
    round: RoundZone,
    fullMiles: number,
    analysis: Pick<Analysis, "available">,
    ignored: ReadonlySet<number> = NONE,
) {
    const applicable = currentExchanges(round);
    const list: ExchangeRecord[] = [];
    const confirmed: Evidence[] = [];
    for (const exchange of applicable) {
        const [evidence] = confirmedEvidence([exchange]);
        if (!evidence || !analysis.available(evidence.question)) continue;
        list.push(exchange);
        if (ignored.has(exchange.seq)) continue;
        confirmed.push({
            ...evidence,
            zoneMiles: zoneMiles(round, fullMiles, exchange.seq),
        });
    }
    return { applicable, list, confirmed };
}
