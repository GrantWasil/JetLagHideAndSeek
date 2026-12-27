import type {
    Adjustment,
    Amount,
    ExchangeRecord,
    FinishedRound,
    Pause,
    Question,
    TeamId,
    TeamView,
} from "./protocol";

export type { Pause };

const MINUTE_MS = 60_000;
const REPLY_MS = 5 * MINUTE_MS;
const PHOTO_REPLY_MS = 10 * MINUTE_MS;

export type ScoredRound = Pick<
    FinishedRound,
    "seekingStartedAt" | "exchanges" | "pauses" | "adjustments"
> & { finishedAt?: number };

/** All times are milliseconds. `raw - rest - overdue` is always `active`. */
export interface Score {
    raw: number;
    rest: number;
    overdue: number;
    active: number;
    final: number;
}

type Span = { start: number; end: number };

/** Sorted spans that never overlap, so adding their lengths counts no moment twice. */
function union(spans: readonly Span[]): Span[] {
    const merged: Span[] = [];
    for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
        if (end <= start) continue;
        const last = merged.at(-1);
        if (last && start <= last.end) last.end = Math.max(last.end, end);
        else merged.push({ start, end });
    }
    return merged;
}

function covered(spans: readonly Span[], from: number, to: number): number {
    return union(
        spans.map(({ start, end }) => ({
            start: Math.max(start, from),
            end: Math.min(end, to),
        })),
    ).reduce((total, { start, end }) => total + end - start, 0);
}

const pauseSpans = (pauses: readonly Pause[]): Span[] =>
    pauses.map(({ startedAt, endedAt = Infinity }) => ({
        start: startedAt,
        end: endedAt,
    }));

/** Every span that stops both the score clock and the reply clock. */
export function stoppages({
    pauses = [],
}: Pick<ScoredRound, "pauses">): readonly Pause[] {
    return pauses;
}

export function isPaused(pauses: readonly Pause[] = []): boolean {
    return pauses.some((pause) => pause.endedAt === undefined);
}

export function replyLimit(question: Question): number {
    return question.kind === "manual" && question.requestPhoto
        ? PHOTO_REPLY_MS
        : REPLY_MS;
}

/** The moment the reply window runs out, or Infinity while a pause holds it open. */
function dueAt(
    { question, askedAt }: ExchangeRecord,
    pauses: readonly Pause[],
): number {
    let due = askedAt + replyLimit(question);
    for (const { start, end } of union(pauseSpans(pauses))) {
        if (start >= due) break;
        due += Math.max(0, end - Math.max(start, askedAt));
    }
    return due;
}

/** For an unanswered question in a finished round, pass the catch time as `now`. */
export function isLate(
    exchange: ExchangeRecord,
    now: number,
    pauses: readonly Pause[] = [],
): boolean {
    return (exchange.reply?.answeredAt ?? now) > dueAt(exchange, pauses);
}

export function replyTimeLeft(
    exchange: ExchangeRecord,
    now: number,
    pauses: readonly Pause[] = [],
): number {
    const { askedAt, question } = exchange;
    const waited = now - askedAt - covered(pauseSpans(pauses), askedAt, now);
    return Math.max(0, replyLimit(question) - waited);
}

export function adjustmentMs({ unit, value }: Amount, active: number): number {
    return unit === "minutes"
        ? value * MINUTE_MS
        : Math.round((active * value) / 100);
}

export function scoreOf(round: ScoredRound, now: number): Score {
    const from = round.seekingStartedAt;
    const to = Math.max(from, round.finishedAt ?? now);
    const pauses = stoppages(round);
    const resting = pauseSpans(pauses);
    const late = round.exchanges.map((exchange) => ({
        start: dueAt(exchange, pauses),
        end: exchange.reply?.answeredAt ?? to,
    }));
    const raw = to - from;
    const rest = covered(resting, from, to);
    const stopped = covered([...resting, ...late], from, to);
    const active = raw - stopped;
    const adjusted = (round.adjustments ?? [])
        .filter((entry: Adjustment) => !entry.revoked)
        .reduce(
            (total, { amount }) => total + adjustmentMs(amount, active),
            active,
        );
    return {
        raw,
        rest,
        overdue: stopped - rest,
        active,
        final: Math.max(0, adjusted),
    };
}

export function scoredRound(view: TeamView): ScoredRound | undefined {
    const { seekingStartedAt } = view;
    return seekingStartedAt === undefined
        ? undefined
        : { ...view, seekingStartedAt };
}

export interface Run {
    roundNumber: number;
    final: number;
}

/** Each team's longest finished run while hiding, by adjusted time. */
export function bestRuns(view: TeamView): Partial<Record<TeamId, Run>> {
    const current = scoredRound(view);
    const finished = [
        ...view.history,
        ...(view.phase === "finished" && current
            ? [
                  {
                      ...current,
                      roundNumber: view.roundNumber,
                      hidingTeam: view.hidingTeam,
                  },
              ]
            : []),
    ];
    const best: Partial<Record<TeamId, Run>> = {};
    for (const round of finished) {
        const { roundNumber, hidingTeam } = round;
        const { final } = scoreOf(round, view.serverNow);
        const known = best[hidingTeam];
        if (!known || final > known.final) {
            best[hidingTeam] = { roundNumber, final };
        }
    }
    return best;
}
