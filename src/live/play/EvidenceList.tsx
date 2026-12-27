import type { ExchangeRecord } from "@/live/protocol";

import { answerText, type Atlas, describe } from "./questions";

/** The answers that narrow this phone's map, and which ones it ignores. */
export interface MapAnswers {
    list: readonly ExchangeRecord[];
    ignored: ReadonlySet<number>;
    toggle: (seq: number) => void;
}

export function IgnoreToggle({
    exchange: { seq },
    answers: { ignored, toggle },
}: {
    exchange: ExchangeRecord;
    answers: MapAnswers;
}) {
    return (
        <label className="play-check">
            <input
                type="checkbox"
                checked={!ignored.has(seq)}
                onChange={() => toggle(seq)}
            />
            Use on my map
            <span className="sr-only">, question {seq}</span>
        </label>
    );
}

export function EvidenceList({
    answers,
    atlas,
}: {
    answers: MapAnswers;
    atlas: Atlas;
}) {
    if (answers.list.length === 0) return null;
    return (
        <section className="play-section" aria-labelledby="evidence-title">
            <h2 id="evidence-title">
                Confirmed answers{" "}
                <span className="num">({answers.list.length})</span>
            </h2>
            <p className="play-muted small">
                Think an answer is misleading? Clear its box to leave it off
                this phone’s map. Nobody else sees your choice.
            </p>
            <ul className="play-exchanges">
                {answers.list.map((exchange) => (
                    <li key={exchange.seq} className="play-exchange">
                        <p className="play-trials__text">
                            {describe(exchange.question, atlas).text}
                        </p>
                        {exchange.reply ? (
                            <p className="play-muted small">
                                Question {exchange.seq} ·{" "}
                                {answerText(
                                    exchange.question,
                                    exchange.reply.answer,
                                )}
                            </p>
                        ) : null}
                        <IgnoreToggle exchange={exchange} answers={answers} />
                    </li>
                ))}
            </ul>
        </section>
    );
}
