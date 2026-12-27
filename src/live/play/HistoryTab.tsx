import { MapPin } from "lucide-react";
import { Fragment } from "react";

import type {
    ExchangeRecord,
    FinishedRound,
    MoveRecord,
    TeamId,
} from "@/live/protocol";

import { clockTime, elapsed } from "./clock";
import { IgnoreToggle, type MapAnswers } from "./EvidenceList";
import {
    answerNote,
    answerText,
    type Atlas,
    describe,
    focusOf,
} from "./questions";
import { ReplyPhoto } from "./ReplyPhoto";
import { teamName } from "./teams";

export interface Shown {
    round: number;
    seq: number;
}

function Exchange({
    round,
    exchange,
    hidingTeam,
    atlas,
    photoIds,
    loadPhoto,
    shown,
    onShow,
    answers,
}: {
    round: number;
    exchange: ExchangeRecord;
    hidingTeam: TeamId;
    atlas: Atlas;
    photoIds: ReadonlySet<string>;
    loadPhoto: (id: string) => Promise<Blob>;
    shown: boolean;
    onShow: (shown: Shown) => void;
    answers: MapAnswers | undefined;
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
                    Waiting for {teamName(hidingTeam)} to answer.
                </p>
            )}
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
                {answers?.list.includes(exchange) ? (
                    <IgnoreToggle exchange={exchange} answers={answers} />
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

function Move({ move, team }: { move: MoveRecord; team: TeamId }) {
    return (
        <li className="play-move">
            <strong>{teamName(team)} moved to a new stop</strong>
            <span className="play-muted small num">
                {clockTime(move.startedAt)} –{" "}
                {move.endedAt === undefined ? "now" : clockTime(move.endedAt)}
                {move.lastSeq > 0
                    ? ". Answers before this don’t apply to the new zone."
                    : ""}
            </span>
        </li>
    );
}

export function HistoryTab({
    roundNumber,
    hidingTeam,
    exchanges,
    moves,
    answers,
    history,
    atlas,
    photoIds,
    loadPhoto,
    shown,
    onShow,
}: {
    roundNumber: number;
    hidingTeam: TeamId;
    exchanges: readonly ExchangeRecord[];
    moves: readonly MoveRecord[] | undefined;
    answers: MapAnswers | undefined;
    history: readonly FinishedRound[];
    atlas: Atlas;
    photoIds: ReadonlySet<string>;
    loadPhoto: (id: string) => Promise<Blob>;
    shown: Shown | undefined;
    onShow: (shown: Shown) => void;
}) {
    const list = (
        round: number,
        team: TeamId,
        items: readonly ExchangeRecord[],
        moved: readonly MoveRecord[] = [],
    ) => {
        const movesAfter = (seq: number) =>
            moved
                .filter((move) => move.lastSeq === seq)
                .reverse()
                .map((move) => (
                    <Move key={move.startedAt} move={move} team={team} />
                ));
        return (
            <ol className="play-exchanges" reversed>
                {[...items].reverse().map((exchange) => (
                    <Fragment key={exchange.seq}>
                        {movesAfter(exchange.seq)}
                        <Exchange
                            round={round}
                            exchange={exchange}
                            hidingTeam={team}
                            atlas={atlas}
                            photoIds={photoIds}
                            loadPhoto={loadPhoto}
                            shown={
                                shown?.round === round &&
                                shown.seq === exchange.seq
                            }
                            onShow={onShow}
                            answers={
                                round === roundNumber ? answers : undefined
                            }
                        />
                    </Fragment>
                ))}
                {movesAfter(0)}
            </ol>
        );
    };
    return (
        <div className="play-scroll">
            <section className="play-section" aria-labelledby="history-now">
                <h2 id="history-now">Round {roundNumber}</h2>
                {exchanges.length > 0 || moves ? (
                    list(roundNumber, hidingTeam, exchanges, moves)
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
                                    found after{" "}
                                    {elapsed(
                                        round.finishedAt -
                                            round.seekingStartedAt,
                                    )}
                                </span>
                            </summary>
                            {round.exchanges.length > 0 || round.moves ? (
                                list(
                                    round.roundNumber,
                                    round.hidingTeam,
                                    round.exchanges,
                                    round.moves,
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
