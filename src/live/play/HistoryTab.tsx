import { Image as ImageIcon, LoaderCircle, MapPin } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { photoId } from "@/live/api";
import type { ExchangeRecord, FinishedRound, TeamId } from "@/live/protocol";

import { clockTime, elapsed } from "./clock";
import {
    answerNote,
    answerText,
    type Atlas,
    describe,
    focusOf,
} from "./questions";
import { teamName } from "./teams";

export interface Shown {
    round: number;
    seq: number;
}

type PhotoState =
    | { state: "idle" }
    | { state: "loading" }
    | { state: "shown"; url: string }
    | { state: "failed" };

function PhotoView({
    id,
    label,
    loadPhoto,
}: {
    id: string;
    label: string;
    loadPhoto: (id: string) => Promise<Blob>;
}) {
    const [photo, setPhoto] = useState<PhotoState>({ state: "idle" });
    const url = photo.state === "shown" ? photo.url : null;
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        if (!url) return;
        return () => URL.revokeObjectURL(url);
    }, [url]);

    const load = () => {
        setPhoto({ state: "loading" });
        loadPhoto(id).then(
            (blob) => {
                if (mounted.current) {
                    setPhoto({
                        state: "shown",
                        url: URL.createObjectURL(blob),
                    });
                }
            },
            () => {
                if (mounted.current) setPhoto({ state: "failed" });
            },
        );
    };

    if (photo.state === "shown") {
        return (
            <figure className="play-photo">
                <img src={photo.url} alt={label} />
                <button
                    type="button"
                    className="secondary compact"
                    onClick={() => setPhoto({ state: "idle" })}
                >
                    Hide photo
                </button>
            </figure>
        );
    }
    return (
        <div className="play-inline">
            <button
                type="button"
                className="secondary compact"
                onClick={() => {
                    if (photo.state !== "loading") load();
                }}
                aria-disabled={photo.state === "loading" ? true : undefined}
            >
                {photo.state === "loading" ? (
                    <LoaderCircle aria-hidden size={16} className="spin" />
                ) : (
                    <ImageIcon aria-hidden size={16} />
                )}
                {photo.state === "loading"
                    ? "Loading photo…"
                    : photo.state === "failed"
                      ? "Try photo again"
                      : "Show photo"}
            </button>
            {photo.state === "failed" ? (
                <span className="play-hint is-error" role="alert">
                    The photo didn’t load.
                </span>
            ) : null}
        </div>
    );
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
}: {
    round: number;
    exchange: ExchangeRecord;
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
    const id = photoId(round, exchange.seq);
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
            </div>
            {reply && photoIds.has(id) ? (
                <PhotoView
                    id={id}
                    label={`Photo from ${teamName(hidingTeam)} for question ${exchange.seq}`}
                    loadPhoto={loadPhoto}
                />
            ) : null}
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
}) {
    const list = (
        round: number,
        team: TeamId,
        items: readonly ExchangeRecord[],
    ) => (
        <ol className="play-exchanges" reversed>
            {[...items].reverse().map((exchange) => (
                <Exchange
                    key={exchange.seq}
                    round={round}
                    exchange={exchange}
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
            <section className="play-section" aria-labelledby="history-now">
                <h2 id="history-now">Round {roundNumber}</h2>
                {exchanges.length > 0 ? (
                    list(roundNumber, hidingTeam, exchanges)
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
                            {round.exchanges.length > 0 ? (
                                list(
                                    round.roundNumber,
                                    round.hidingTeam,
                                    round.exchanges,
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
