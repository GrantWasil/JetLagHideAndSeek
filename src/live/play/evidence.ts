import type { Analysis, Evidence } from "@/live/analysis";
import type { ExchangeRecord, MoveRecord, TeamView } from "@/live/protocol";

import { confirmedEvidence } from "./questions";

type RoundZone = Pick<TeamView, "exchanges" | "moves" | "zoneSizes">;

const NONE: ReadonlySet<number> = new Set();

export function openMove(view: TeamView): MoveRecord | undefined {
    const last = view.moves?.at(-1);
    return last && last.endedAt === undefined ? last : undefined;
}

export function zoneMiles({ zoneSizes }: RoundZone, fullMiles: number): number {
    return zoneSizes?.at(-1)?.radiusMiles ?? fullMiles;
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

/** Whether ignoring this answer could change the map. */
export function narrowsMap(
    exchange: ExchangeRecord,
    analysis: Pick<Analysis, "available">,
): boolean {
    return confirmedEvidence([exchange]).some(
        ({ question, answer }) =>
            (answer.type === "code" || answer.type === "choice") &&
            analysis.available(question),
    );
}

/**
 * Each answer keeps the zone size from when its question was asked. A zone that
 * shrank later must not rule out places the hiders could have answered from.
 */
export function roundEvidence(
    round: RoundZone,
    fullMiles: number,
    ignored: ReadonlySet<number> = NONE,
): Evidence[] {
    return currentExchanges(round).flatMap((exchange) => {
        if (ignored.has(exchange.seq)) return [];
        const size = round.zoneSizes?.findLast(
            ({ lastSeq }) => exchange.seq > lastSeq,
        );
        return confirmedEvidence([exchange]).map((evidence) => ({
            ...evidence,
            zoneMiles: size?.radiusMiles ?? fullMiles,
        }));
    });
}
