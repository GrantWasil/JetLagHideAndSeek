import { Camera, LocateFixed, MapPin, X } from "lucide-react";

import type { Suggestion } from "@/live/analysis";
import { answerFits, type ExchangeRecord, outcomesOf } from "@/live/protocol";

import { clockTime } from "./clock";
import { formatAccuracy, type Locating, type PhotoDraft } from "./hooks";
import { PHOTO_ACCEPT } from "./photo";
import { type Atlas, describe, type Outcome, outcomeLabel } from "./questions";
import {
    currentPick,
    type Pick,
    type ReplyDraft,
    samePick,
    suggestedOutcome,
} from "./reply";

function kb(bytes: number): string {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function PhotoField({
    draft,
    seekers,
}: {
    draft: PhotoDraft;
    seekers: string;
}) {
    const { photo, working, error, choose, clear } = draft;
    return (
        <div className="play-field">
            <span className="play-label" id="answer-photo-label">
                Photo (optional)
            </span>
            {photo ? (
                <figure className="play-photo">
                    <img
                        src={photo.url}
                        alt="The photo you will send"
                        width={photo.width}
                        height={photo.height}
                    />
                    <figcaption className="play-muted small num">
                        {photo.width} × {photo.height} · {kb(photo.bytes)} ·
                        location and camera details removed
                    </figcaption>
                </figure>
            ) : null}
            {photo ? (
                <p className="play-hint is-warning">
                    {seekers} will see everything in this photo. Check that it
                    shows only what you mean to share.
                </p>
            ) : null}
            <div
                className="play-inline"
                role="group"
                aria-labelledby="answer-photo-label"
            >
                <label className="secondary compact play-file">
                    <input
                        type="file"
                        accept={PHOTO_ACCEPT}
                        className="sr-only"
                        disabled={working}
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) choose(file);
                        }}
                    />
                    <Camera aria-hidden size={16} />
                    {working
                        ? "Preparing photo…"
                        : photo
                          ? "Change photo"
                          : "Add photo"}
                </label>
                {photo ? (
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={clear}
                    >
                        <X aria-hidden size={16} />
                        Remove photo
                    </button>
                ) : null}
            </div>
            {error ? (
                <p className="play-hint is-error" role="alert">
                    {error}
                </p>
            ) : null}
        </div>
    );
}

export function AnswerForm({
    canReplace,
    overdue,
    cost,
    exchange,
    atlas,
    reply,
    onReply,
    suggestion,
    locating,
    onLocate,
    onForgetLocation,
    onShow,
    photo,
    seekers,
}: {
    exchange: ExchangeRecord;
    canReplace: boolean;
    overdue: boolean;
    cost?: string;
    atlas: Atlas;
    reply: ReplyDraft;
    onReply: (change: Partial<ReplyDraft>) => void;
    suggestion: Suggestion | null;
    locating: Locating;
    onLocate: () => void;
    onForgetLocation: () => void;
    onShow: () => void;
    photo: PhotoDraft;
    seekers: string;
}) {
    const { question } = exchange;
    const text = describe(question, atlas);
    const manual = question.kind === "manual";
    const suggested = suggestedOutcome(suggestion);
    const pick = currentPick(reply, suggestion);
    const unable = pick?.type === "unable";
    const allowNull = answerFits(question, { type: "null" });
    const special = pick && pick.type !== "outcome" && !unable;
    const choose = (next: Pick) => onReply({ pick: next, touched: true });
    const option = (id: string, label: string, value: Pick, hint?: string) => (
        <label key={id} className="play-answer-option">
            <input
                type="radio"
                name="answer-pick"
                checked={samePick(pick, value)}
                onChange={() => choose(value)}
            />
            <span>
                {label}
                {hint ? (
                    <span className="play-muted small"> {hint}</span>
                ) : null}
            </span>
        </label>
    );

    return (
        <section className="play-section" aria-labelledby="answer-title">
            <h2 id="answer-title">
                Question {exchange.seq} from {seekers}
            </h2>
            <div className="play-question">
                <p className="play-question__text">{text.text}</p>
                {text.hint ? (
                    <p className="play-muted small">{text.hint}</p>
                ) : null}
                <p className="play-muted small">
                    Asked {clockTime(exchange.askedAt)}
                    {exchange.askedBy ? ` by ${exchange.askedBy}` : ""}
                    {manual ? null : (
                        <>
                            {" · "}
                            <button
                                type="button"
                                className="play-link"
                                onClick={onShow}
                            >
                                <MapPin aria-hidden size={14} />
                                Show on map
                            </button>
                        </>
                    )}
                </p>
            </div>
            {cost &&
                !overdue &&
                (!special || pick.type === "null") &&
                (!unable || pick.photoUnavailable) && (
                    <p className="play-muted small">On-time answer · {cost}</p>
                )}
            {manual ? null : (
                <div className="play-suggest" aria-live="polite">
                    {suggestion ? (
                        <p>
                            {suggested !== null ? (
                                <strong>
                                    Suggested:{" "}
                                    {outcomeLabel(question, suggested)}.{" "}
                                </strong>
                            ) : null}
                            {suggestion.reason}
                        </p>
                    ) : null}
                    <div className="play-inline">
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={onLocate}
                            disabled={locating.state === "asking"}
                        >
                            <LocateFixed aria-hidden size={16} />
                            {locating.state === "asking"
                                ? "Locating…"
                                : locating.state === "found"
                                  ? "Check again"
                                  : "Check with my location"}
                        </button>
                        {locating.state === "found" ? (
                            <button
                                type="button"
                                className="secondary compact"
                                onClick={onForgetLocation}
                            >
                                Use my zone instead
                            </button>
                        ) : null}
                    </div>
                    <p className="play-muted small">
                        {locating.state === "found"
                            ? `Using your location ${formatAccuracy(locating.fix.accuracyMeters)}. It stays on this phone.`
                            : locating.state === "failed"
                              ? locating.message
                              : "Your location stays on this phone and is never sent."}
                    </p>
                </div>
            )}
            {manual ? (
                <>
                    <div className="play-field">
                        <label htmlFor="answer-text">Your answer</label>
                        <textarea
                            id="answer-text"
                            rows={3}
                            maxLength={500}
                            value={reply.text}
                            disabled={unable || !!special}
                            onChange={(event) =>
                                onReply({
                                    text: event.target.value,
                                    touched: true,
                                })
                            }
                        />
                        {question.requestPhoto ? (
                            <p className="play-muted small">
                                They asked for a photo. A photo on its own is a
                                fine answer.
                            </p>
                        ) : null}
                    </div>
                    <label className="play-check">
                        <input
                            type="checkbox"
                            checked={unable}
                            onChange={(event) =>
                                onReply({
                                    pick: event.target.checked
                                        ? { type: "unable" }
                                        : null,
                                    touched: true,
                                })
                            }
                        />
                        We can’t answer this
                    </label>
                    {unable && question.requestPhoto && question.catalogId && (
                        <>
                            <label className="play-check">
                                <input
                                    type="checkbox"
                                    checked={!!pick.photoUnavailable}
                                    onChange={(event) =>
                                        choose(
                                            event.target.checked
                                                ? {
                                                      type: "unable",
                                                      photoUnavailable: true,
                                                  }
                                                : { type: "unable" },
                                        )
                                    }
                                />
                                The subject is missing from our zone or endgame
                                rules prevent this photo.
                            </label>
                            {!overdue && !pick.photoUnavailable && (
                                <p className="play-muted small">
                                    Check the sheet before drawing if neither
                                    applies.
                                </p>
                            )}
                        </>
                    )}
                </>
            ) : (
                <fieldset className="play-answer">
                    <legend>Your answer</legend>
                    {outcomesOf(question).map((outcome: Outcome) =>
                        option(
                            String(outcome),
                            outcomeLabel(question, outcome),
                            { type: "outcome", outcome },
                            suggested === outcome ? "(suggested)" : undefined,
                        ),
                    )}
                    {option("unable", "Unable to answer", { type: "unable" })}
                </fieldset>
            )}
            {(!overdue || allowNull || special) && (
                <details className="play-round" open={special || undefined}>
                    <summary>Other outcomes and cards</summary>
                    <fieldset className="play-answer">
                        <legend className="sr-only">Other outcomes</legend>
                        {allowNull &&
                            option(
                                "null",
                                "Null answer",
                                { type: "null" },
                                overdue
                                    ? "No eligible target in play. Late replies earn no draw."
                                    : "No eligible target in play. Earn the usual draw.",
                            )}
                        {!overdue &&
                            option(
                                "veto",
                                "Veto",
                                { type: "veto" },
                                "No draw. A repeat costs more.",
                            )}
                        {!overdue &&
                            question.catalogId &&
                            option(
                                "remove",
                                "Gilded Inquiry",
                                { type: "remove" },
                                "Veto and remove for this round. No draw.",
                            )}
                        {!overdue &&
                            canReplace &&
                            option(
                                "randomize",
                                "Randomize",
                                { type: "randomize" },
                                "Replace with an unused question in this family. No draw.",
                            )}
                    </fieldset>
                    {special && (
                        <button
                            type="button"
                            className="play-link"
                            onClick={() => onReply({ pick: null })}
                        >
                            Back to regular answer
                        </button>
                    )}
                </details>
            )}
            {special && (
                <p className="play-hint">
                    Only this outcome will be sent. The map stays unchanged.
                </p>
            )}
            {special || (manual && !unable) ? null : (
                <div className="play-field">
                    <label htmlFor="answer-note">Note (optional)</label>
                    <input
                        id="answer-note"
                        maxLength={280}
                        value={reply.note}
                        autoComplete="off"
                        onChange={(event) =>
                            onReply({ note: event.target.value, touched: true })
                        }
                    />
                </div>
            )}
            {(!special || photo.photo) && (
                <PhotoField draft={photo} seekers={seekers} />
            )}
        </section>
    );
}
