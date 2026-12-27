import { MapPin } from "lucide-react";
import type { ReactNode } from "react";

import { rewardText } from "@/live/inquiry";
import type { ExchangeRecord, FinishedRound, TeamId } from "@/live/protocol";
import { type Pause, scoreOf, stoppages } from "@/live/scoring";

import { clockTime, elapsed } from "./clock";
import {
    answerNote,
    answerText,
    type Atlas,
    describe,
    focusOf,
} from "./questions";
import { ReplyPhoto } from "./ReplyPhoto";
import { teamName } from "./teams";

function roundResult(round: FinishedRound): string {
    const { raw, final } = scoreOf(round, round.finishedAt);
    return final === raw
        ? `found after ${elapsed(raw)}`
        : `final time ${elapsed(final)}`;
}

export interface Shown {
    round: number;
    seq: number;
}

function Exchange({
    round,
    exchange,
    reward,
    finished,
    hidingTeam,
    atlas,
    photoIds,
    loadPhoto,
    shown,
    onShow,
}: {
    round: number;
    exchange: ExchangeRecord;
    reward?: string;
    finished: boolean;
    hidingTeam: TeamId;
    atlas: Atlas;
    photoIds: ReadonlySet<string>;
    loadPhoto: (id: string) => Promise<Blob>;
    shown: boolean;
    onShow: (shown: Shown) => void;
}) {
    const { question, reply } = exchange;
    const text = describe(question, atlas);
    const note = reply ? answerNote(reply.answer) : undefined;
    return (
        <li className="play-exchange" data-shown={shown ? "" : undefined}>
            <p className="play-label num">
                Question {exchange.seq} · {clockTime(exchange.askedAt)}
                {exchange.askedBy ? ` · ${exchange.askedBy}` : ""}
            </p>
            <p className="play-question__text">{text.text}</p>
            {reply ? (
                <p className="play-exchange__answer">
                    <strong>{answerText(question, reply.answer)}</strong>
                    {note ? <span> “{note}”</span> : null}
                    <span className="play-muted small">
                        {" "}
                        {teamName(hidingTeam)} · {clockTime(reply.answeredAt)}
                        {reply.answeredBy ? ` · ${reply.answeredBy}` : ""}
                    </span>
                </p>
            ) : (
                <p className="play-muted">
                    {finished
                        ? "Round ended before an answer. No draw."
                        : `Waiting for ${teamName(hidingTeam)} to answer.`}
                </p>
            )}
            {reward && <p className="play-hint">{reward}</p>}
            <div className="play-inline">
                {focusOf(question) ? (
                    <button
                        type="button"
                        className="secondary compact"
                        aria-pressed={shown}
                        onClick={() => onShow({ round, seq: exchange.seq })}
                    >
                        <MapPin aria-hidden size={16} />
                        {shown ? "On the map" : "Show on map"}
                    </button>
                ) : null}
            </div>
            {reply && (
                <ReplyPhoto
                    round={round}
                    seq={exchange.seq}
                    team={teamName(hidingTeam)}
                    photoIds={photoIds}
                    loadPhoto={loadPhoto}
                />
            )}
        </li>
    );
}

export function HistoryTab({
    roundNumber,
    hidingTeam,
    exchanges,
    history,
    atlas,
    photoIds,
    loadPhoto,
    shown,
    onShow,
    standings,
    scoreFor,
    pauses,
    finished,
}: {
    roundNumber: number;
    hidingTeam: TeamId;
    exchanges: readonly ExchangeRecord[];
    history: readonly FinishedRound[];
    atlas: Atlas;
    photoIds: ReadonlySet<string>;
    loadPhoto: (id: string) => Promise<Blob>;
    shown: Shown | undefined;
    onShow: (shown: Shown) => void;
    standings: ReactNode;
    pauses: readonly Pause[];
    finished: boolean;
    scoreFor: (round: FinishedRound) => ReactNode;
}) {
    const list = (
        round: number,
        team: TeamId,
        items: readonly ExchangeRecord[],
        stopped: readonly Pause[],
    ) => (
        <ol className="play-exchanges" reversed>
            {[...items].reverse().map((exchange) => (
                <Exchange
                    key={exchange.seq}
                    round={round}
                    exchange={exchange}
                    finished={finished || round < roundNumber}
                    reward={rewardText(exchange, items, stopped)}
                    hidingTeam={team}
                    atlas={atlas}
                    photoIds={photoIds}
                    loadPhoto={loadPhoto}
                    shown={shown?.round === round && shown.seq === exchange.seq}
                    onShow={onShow}
                />
            ))}
        </ol>
    );
    return (
        <div className="play-scroll">
            {standings}
            <section className="play-section" aria-labelledby="history-now">
                <h2 id="history-now">Round {roundNumber}</h2>
                {exchanges.length > 0 ? (
                    list(roundNumber, hidingTeam, exchanges, pauses)
                ) : (
                    <p className="play-muted">No questions yet this round.</p>
                )}
            </section>
            {history.length > 0 ? (
                <section
                    className="play-section"
                    aria-labelledby="history-past"
                >
                    <h2 id="history-past">Earlier rounds</h2>
                    {[...history].reverse().map((round) => (
                        <details key={round.roundNumber} className="play-round">
                            <summary>
                                <span>
                                    Round {round.roundNumber} ·{" "}
                                    {teamName(round.hidingTeam)} hid
                                </span>
                                <span className="num">
                                    {roundResult(round)}
                                </span>
                            </summary>
                            {scoreFor(round)}
                            {round.exchanges.length > 0 ? (
                                list(
                                    round.roundNumber,
                                    round.hidingTeam,
                                    round.exchanges,
                                    stoppages(round),
                                )
                            ) : (
                                <p className="play-muted">
                                    No questions that round.
                                </p>
                            )}
                        </details>
                    ))}
                </section>
            ) : null}
        </div>
    );
}
