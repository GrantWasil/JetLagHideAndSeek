import {
    ArrowUpDown,
    LocateFixed,
    MapPin,
    Plus,
    Search,
    X,
} from "lucide-react";
import { type Dispatch, useMemo, useRef, useState } from "react";

import { type Analysis, distanceMiles } from "@/live/analysis";
import type { Board, BoardStop } from "@/live/board";
import { canAsk, drawText, requiredReplacement } from "@/live/inquiry";
import {
    type ExchangeRecord,
    MAX_TENTACLE_CHOICES,
    type Question,
} from "@/live/protocol";
import { entries } from "@/live/questionBook";

import { manualTentacle, PLACE_DATA_GAP, prepare } from "./catalog";
import { CatalogPicker } from "./CatalogPicker";
import {
    CATEGORIES,
    type Draft,
    type DraftAction,
    type DraftEnv,
    KINDS,
    MATCH_TOPICS,
    MEASURE_TOPICS,
    needsStop,
    type Parsed,
    parseMiles,
    type Pin,
    type Plan,
    type PlanAction,
    type Target,
} from "./draft";
import { EvidenceList, type MapAnswers } from "./EvidenceList";
import { type DataStatus, formatAccuracy, type Locating } from "./hooks";
import {
    type Atlas,
    CATEGORY_LABEL,
    describe,
    KIND_LABEL,
    type Outcome,
    outcomeLabel,
    type previewAnswers,
} from "./questions";
import { formatCount, formatMiles, routeLabel, stopMeta } from "./stops";
import { Action, StopSearch } from "./ui";

export interface PlanPreview extends ReturnType<typeof previewAnswers> {
    trialCounts: ReadonlyMap<number, number>;
}

const RADIUS_PRESETS = ["0.5", "1", "3", "5", "10"];

function PinField({
    id,
    label,
    pin,
    target,
    active,
    stopsOnly,
    board,
    atlas,
    locating,
    onTarget,
    onPin,
    onLocate,
}: {
    id: string;
    label: string;
    pin: Pin;
    target: Target;
    active: boolean;
    stopsOnly: boolean;
    board: { stops: readonly BoardStop[] };
    atlas: Atlas;
    locating: Locating;
    onTarget: (target: Target) => void;
    onPin: (pin: Pin) => void;
    onLocate: (target: Target) => void;
}) {
    const [finding, setFinding] = useState(false);
    const stop = pin.stopId ? atlas.stopById.get(pin.stopId) : undefined;
    return (
        <div className="play-pin" data-active={active ? "" : undefined}>
            <div className="play-pin__head">
                <span className="play-pin__label" id={`${id}-label`}>
                    {label}
                </span>
                <span className="play-pin__value">
                    <MapPin aria-hidden size={16} />
                    {pin.label}
                </span>
            </div>
            {stop ? (
                <p className="play-muted small">
                    {stopMeta(stop, atlas.routeById)}
                </p>
            ) : null}
            <div
                className="play-pin__tools"
                aria-labelledby={`${id}-label`}
                role="group"
            >
                <button
                    type="button"
                    className="secondary compact"
                    aria-pressed={active}
                    onClick={() => onTarget(target)}
                >
                    <MapPin aria-hidden size={16} />
                    {active ? "Tap the map" : "Use map"}
                </button>
                <button
                    type="button"
                    className="secondary compact"
                    aria-expanded={finding}
                    onClick={() => setFinding(!finding)}
                >
                    <Search aria-hidden size={16} />
                    Find stop
                </button>
                <button
                    type="button"
                    className="secondary compact"
                    onClick={() => onLocate(target)}
                    disabled={locating.state === "asking"}
                >
                    <LocateFixed aria-hidden size={16} />
                    {locating.state === "asking" ? "Locating…" : "My location"}
                </button>
            </div>
            {active ? (
                <p className="play-hint">
                    {stopsOnly
                        ? "Tap a stop on the map. The nearest stop is used."
                        : "Tap the map or a stop to move this pin."}
                </p>
            ) : null}
            {locating.state === "failed" ? (
                <p className="play-hint is-warning">{locating.message}</p>
            ) : locating.state === "found" &&
              pin.label.startsWith("Your location") ? (
                <p className="play-hint">
                    Accuracy {formatAccuracy(locating.fix.accuracyMeters)}. Your
                    location goes into the question only if you send it.
                </p>
            ) : null}
            {finding ? (
                <StopSearch
                    stops={board.stops}
                    routes={atlas.routeById}
                    label={`Find a stop for ${label.toLowerCase()}`}
                    onPick={(picked) => {
                        onPin({
                            lat: picked.lat,
                            lng: picked.lng,
                            label: picked.name,
                            stopId: picked.id,
                        });
                        setFinding(false);
                    }}
                />
            ) : null}
        </div>
    );
}

function MilesField({
    value,
    onChange,
    presets,
}: {
    value: string;
    onChange: (value: string) => void;
    presets: readonly string[];
}) {
    const invalid = parseMiles(value) === null;
    return (
        <div className="play-field">
            <label htmlFor="plan-miles">Distance</label>
            <div className="play-unit">
                <input
                    id="plan-miles"
                    inputMode="decimal"
                    autoComplete="off"
                    value={value}
                    aria-invalid={invalid}
                    onChange={(event) => onChange(event.target.value)}
                />
                <span>mi</span>
            </div>
            <div
                className="play-chips"
                role="group"
                aria-label="Common distances"
            >
                {presets.map((preset) => (
                    <button
                        key={preset}
                        type="button"
                        className="play-chip"
                        aria-pressed={value.trim() === preset}
                        onClick={() => onChange(preset)}
                    >
                        {preset} mi
                    </button>
                ))}
            </div>
        </div>
    );
}

function CategorySelect({
    value,
    onChange,
}: {
    value: Draft["category"];
    onChange: (value: Draft["category"]) => void;
}) {
    return (
        <div className="play-field">
            <label htmlFor="plan-category">Kind of place</label>
            <select
                id="plan-category"
                value={value}
                onChange={(event) =>
                    onChange(event.target.value as Draft["category"])
                }
            >
                {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                        {CATEGORY_LABEL[category].one}
                    </option>
                ))}
            </select>
        </div>
    );
}

function Fields({
    draft,
    edit,
    analysis,
    placesStatus,
    board,
    atlas,
    locating,
    onLocate,
}: {
    draft: Draft;
    edit: (action: DraftAction) => void;
    analysis: Analysis;
    placesStatus: DataStatus;
    board: Board;
    atlas: Atlas;
    locating: Locating;
    onLocate: (target: Target) => void;
}) {
    const pin = (target: Target, label: string, value: Pin) => (
        <PinField
            id={`plan-${target}`}
            label={label}
            pin={value}
            target={target}
            active={draft.target === target}
            stopsOnly={needsStop(draft)}
            board={board}
            atlas={atlas}
            locating={locating}
            onTarget={(next) => edit({ type: "target", target: next })}
            onPin={(next) => {
                edit({ type: "target", target });
                edit({ type: "pin", pin: next });
            }}
            onLocate={onLocate}
        />
    );
    const nearestPlace = useMemo(() => {
        if (draft.kind !== "matching" && draft.kind !== "measuring")
            return undefined;
        const topic = draft.kind === "matching" ? draft.match : draft.measure;
        if (topic !== "nearest-landmark") return undefined;
        return analysis.places(draft.category, draft.point, 50)[0];
    }, [
        analysis,
        draft.kind,
        draft.match,
        draft.measure,
        draft.category,
        draft.point,
    ]);
    const nearbyCount = useMemo(
        () =>
            draft.kind === "tentacles" && draft.source === "nearby"
                ? analysis.places(
                      draft.category,
                      draft.point,
                      parseMiles(draft.miles) ?? 0,
                  ).length
                : 0,
        [
            analysis,
            draft.kind,
            draft.source,
            draft.category,
            draft.point,
            draft.miles,
        ],
    );
    const routes = useMemo(
        () =>
            [...atlas.routeById.values()].sort(
                (a, b) =>
                    (a.mode === b.mode ? 0 : a.mode === "rail" ? -1 : 1) ||
                    a.code.localeCompare(b.code, "en", { numeric: true }),
            ),
        [atlas],
    );

    const pinMiles = distanceMiles(draft.point, draft.end);

    switch (draft.kind) {
        case "radius":
            return (
                <>
                    {pin("point", "Center", draft.point)}
                    <MilesField
                        value={draft.miles}
                        presets={RADIUS_PRESETS}
                        onChange={(value) => edit({ type: "miles", value })}
                    />
                </>
            );
        case "thermometer":
            return (
                <>
                    {pin("point", "Start", draft.point)}
                    {pin("end", "End", draft.end)}
                    <div className="play-inline">
                        <p className="play-muted small num">
                            {formatMiles(pinMiles)} between the pins
                        </p>
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() => edit({ type: "swap" })}
                        >
                            <ArrowUpDown aria-hidden size={16} />
                            Swap start and end
                        </button>
                    </div>
                    {draft.rule?.kind === "thermometer" && (
                        <p className="play-hint">
                            Minimum travel distance{" "}
                            {formatMiles(draft.rule.minMiles)}. Tell the hiders
                            before you start.
                        </p>
                    )}
                </>
            );
        case "matching": {
            const stopTopic = needsStop(draft);
            return (
                <>
                    <div className="play-field">
                        <label htmlFor="plan-match">Compare</label>
                        <select
                            id="plan-match"
                            value={draft.match}
                            onChange={(event) =>
                                edit({
                                    type: "match",
                                    topic: event.target.value as Draft["match"],
                                })
                            }
                        >
                            {MATCH_TOPICS.map((topic) => (
                                <option key={topic.id} value={topic.id}>
                                    {topic.label}
                                </option>
                            ))}
                        </select>
                    </div>
                    {draft.match === "route" ? (
                        <div className="play-field">
                            <label htmlFor="plan-route">Route</label>
                            <select
                                id="plan-route"
                                value={draft.routeId}
                                onChange={(event) =>
                                    edit({
                                        type: "route",
                                        routeId: event.target.value,
                                    })
                                }
                            >
                                <option value="" disabled>
                                    Choose a route
                                </option>
                                {routes.map((route) => (
                                    <option key={route.id} value={route.id}>
                                        {routeLabel(route)} · {route.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    ) : (
                        pin(
                            "point",
                            stopTopic ? "Stop" : "Your pin",
                            draft.point,
                        )
                    )}
                    {draft.match === "nearest-landmark" ? (
                        <CategorySelect
                            value={draft.category}
                            onChange={(category) =>
                                edit({ type: "category", category })
                            }
                        />
                    ) : null}
                    {nearestPlace ? (
                        <p className="play-muted small">
                            Nearest {CATEGORY_LABEL[draft.category].one} to your
                            pin: {nearestPlace.name}
                        </p>
                    ) : null}
                    {(draft.match === "county" ||
                        draft.match === "municipality") &&
                    placesStatus === "ready" ? (
                        <p className="play-muted small">
                            Your pin is in{" "}
                            {atlas.area(draft.match, draft.point) ??
                                "an area without data"}
                            .
                        </p>
                    ) : null}
                </>
            );
        }
        case "measuring":
            return (
                <>
                    <div className="play-field">
                        <label htmlFor="plan-measure">Closer to</label>
                        <select
                            id="plan-measure"
                            value={draft.measure}
                            onChange={(event) =>
                                edit({
                                    type: "measure",
                                    topic: event.target
                                        .value as Draft["measure"],
                                })
                            }
                        >
                            {MEASURE_TOPICS.map((topic) => (
                                <option key={topic.id} value={topic.id}>
                                    {topic.label}
                                </option>
                            ))}
                        </select>
                    </div>
                    {draft.measure === "nearest-landmark" ? (
                        <CategorySelect
                            value={draft.category}
                            onChange={(category) =>
                                edit({ type: "category", category })
                            }
                        />
                    ) : null}
                    {pin("point", "Your pin", draft.point)}
                    {nearestPlace ? (
                        <p className="play-muted small">
                            Nearest {CATEGORY_LABEL[draft.category].one} to your
                            pin: {nearestPlace.name}
                        </p>
                    ) : null}
                </>
            );
        case "tentacles":
            return (
                <>
                    {board.setup.size === "small" && (
                        <p className="play-hint">
                            Custom question. Official Tentacles start in Medium
                            games.
                        </p>
                    )}
                    {pin("point", "Center", draft.point)}
                    <MilesField
                        value={draft.miles}
                        presets={["0.5", "1", "2", "5"]}
                        onChange={(value) => edit({ type: "miles", value })}
                    />
                    <fieldset className="play-choices">
                        <legend>Places to choose from</legend>
                        <div className="play-choices__row">
                            <label>
                                <input
                                    type="radio"
                                    name="plan-source"
                                    checked={draft.source === "nearby"}
                                    onChange={() =>
                                        edit({
                                            type: "source",
                                            source: "nearby",
                                        })
                                    }
                                />
                                <span>Nearby places</span>
                            </label>
                            <label>
                                <input
                                    type="radio"
                                    name="plan-source"
                                    checked={draft.source === "custom"}
                                    onChange={() =>
                                        edit({
                                            type: "source",
                                            source: "custom",
                                        })
                                    }
                                />
                                <span>Your own</span>
                            </label>
                        </div>
                    </fieldset>
                    {draft.source === "nearby" ? (
                        <CategorySelect
                            value={draft.category}
                            onChange={(category) =>
                                edit({ type: "category", category })
                            }
                        />
                    ) : null}
                    {draft.source === "nearby" ? (
                        nearbyCount > MAX_TENTACLE_CHOICES &&
                        draft.rule?.kind !== "tentacles" ? (
                            <p className="play-hint is-warning" role="status">
                                Lists only the {MAX_TENTACLE_CHOICES} nearest of{" "}
                                {nearbyCount}{" "}
                                {CATEGORY_LABEL[draft.category].many}. To cover
                                them all, shorten the distance or ask in{" "}
                                {KIND_LABEL.manual}.
                            </p>
                        ) : nearbyCount > 0 ? (
                            <p className="play-hint">
                                From OpenStreetMap, which can miss places. Check
                                the list before you send it.
                            </p>
                        ) : null
                    ) : (
                        <div className="play-places">
                            {draft.custom.length > 0 ? (
                                <ul aria-label="Your places">
                                    {draft.custom.map((place, i) => (
                                        <li key={place.id}>
                                            <input
                                                aria-label={`Name of place ${i + 1}`}
                                                value={place.name}
                                                maxLength={80}
                                                aria-invalid={
                                                    !place.name.trim()
                                                }
                                                onChange={(event) =>
                                                    edit({
                                                        type: "rename",
                                                        id: place.id,
                                                        name: event.target
                                                            .value,
                                                    })
                                                }
                                            />
                                            <button
                                                type="button"
                                                className="icon-button"
                                                aria-label={`Remove ${place.name || `place ${i + 1}`}`}
                                                onClick={() =>
                                                    edit({
                                                        type: "remove",
                                                        id: place.id,
                                                    })
                                                }
                                            >
                                                <X aria-hidden size={18} />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            <button
                                type="button"
                                className="secondary compact"
                                aria-pressed={draft.target === "choice"}
                                disabled={
                                    draft.custom.length >= MAX_TENTACLE_CHOICES
                                }
                                onClick={() =>
                                    edit({
                                        type: "target",
                                        target:
                                            draft.target === "choice"
                                                ? "point"
                                                : "choice",
                                    })
                                }
                            >
                                <Plus aria-hidden size={16} />
                                {draft.target === "choice"
                                    ? "Now tap the map"
                                    : "Add place"}
                            </button>
                        </div>
                    )}
                </>
            );
        case "manual":
            return (
                <>
                    <div className="play-field">
                        <label htmlFor="plan-text">Question</label>
                        <textarea
                            id="plan-text"
                            rows={3}
                            maxLength={500}
                            value={draft.text}
                            placeholder="What can you see from your stop?"
                            onChange={(event) =>
                                edit({ type: "text", text: event.target.value })
                            }
                        />
                    </div>
                    <label className="play-check">
                        <input
                            type="checkbox"
                            checked={draft.requestPhoto}
                            onChange={(event) =>
                                edit({
                                    type: "requestPhoto",
                                    on: event.target.checked,
                                })
                            }
                        />
                        Ask for a photo
                    </label>
                </>
            );
    }
}

function OutcomeButtons({
    question,
    preview,
    outcome,
    onPick,
}: {
    question: Question;
    preview: PlanPreview;
    outcome: Outcome | null;
    onPick: (outcome: Outcome | null) => void;
}) {
    const { available, choices, overlap } = preview;
    if (!available) return null;
    return (
        <div
            className="play-outcomes"
            role="group"
            aria-label="Preview an answer"
        >
            <p className="play-label">If they answer</p>
            <div className="play-outcomes__row">
                {Array.from(choices, ([option, { size: count }]) => (
                    <button
                        key={String(option)}
                        type="button"
                        className="play-outcome"
                        aria-pressed={outcome === option}
                        data-empty={count === 0 ? "" : undefined}
                        onClick={() =>
                            onPick(outcome === option ? null : option)
                        }
                    >
                        <span>{outcomeLabel(question, option)}</span>
                        <span className="num">
                            {formatCount(count)}{" "}
                            {count === 1 ? "zone" : "zones"}
                        </span>
                    </button>
                ))}
            </div>
            {overlap > 0 && (
                <p className="play-muted small num">
                    {formatCount(overlap)}{" "}
                    {overlap === 1 ? "zone fits" : "zones fit"}{" "}
                    {choices.size === 2
                        ? "either answer."
                        : "more than one answer."}
                </p>
            )}
        </div>
    );
}

export function PlanTab({
    exchanges,
    plan,
    dispatch,
    parsed,
    preview,
    outcome,
    analysis,
    placesStatus,
    board,
    atlas,
    env,
    locating,
    seeker,
    sendBlocked,
    sending,
    answers,
    onSend,
    onLocate,
}: {
    plan: Plan;
    exchanges: readonly ExchangeRecord[];
    dispatch: Dispatch<PlanAction>;
    parsed: Parsed;
    preview: PlanPreview;
    outcome: Outcome | null;
    analysis: Analysis;
    placesStatus: DataStatus;
    board: Board;
    atlas: Atlas;
    env: DraftEnv;
    locating: Locating;
    seeker: boolean;
    sendBlocked: string | null;
    sending: boolean;
    answers: MapAnswers | undefined;
    onSend: (question: Question) => void;
    onLocate: (target: Target) => void;
}) {
    const { draft } = plan;
    const required = requiredReplacement(exchanges);
    const official = entries.get(draft.catalogId ?? "");
    const context = { board, draft, env, analysis, placesStatus };
    const editor = useRef<HTMLDivElement>(null);
    const edit = (action: DraftAction) => dispatch({ type: "edit", action });
    const question = parsed.ok ? parsed.question : null;
    const text = question ? describe(question, atlas) : null;
    const problem = parsed.ok
        ? null
        : placesStatus !== "ready" &&
            draft.kind === "tentacles" &&
            draft.source === "nearby" &&
            parseMiles(draft.miles) !== null
          ? `${PLACE_DATA_GAP[placesStatus]} You can name your own places.`
          : parsed.problem;
    const missingData =
        question && !preview.available
            ? question.kind === "manual"
                ? "Photo and text questions don't change the map."
                : placesStatus === "loading"
                  ? "Place data is still loading, so this phone can't preview this answer yet."
                  : "This phone has no map data for this question, so it can't preview the answer."
            : null;

    return (
        <>
            <div className="play-scroll">
                <section className="play-section" aria-labelledby="plan-title">
                    <h2 id="plan-title" className="sr-only">
                        Try a question
                    </h2>
                    <div className="play-row">
                        <CatalogPicker
                            editor={editor}
                            exchanges={exchanges}
                            context={context}
                            onPick={(fill, catalogId) =>
                                dispatch({ type: "fill", fill, catalogId })
                            }
                        />
                        <button
                            type="button"
                            className="play-link"
                            onClick={() => dispatch({ type: "fresh", board })}
                        >
                            Try another
                        </button>
                    </div>
                    <p className="play-muted small">
                        {seeker
                            ? "Trials stay on this phone. Teammates don't see them."
                            : "Trials stay on this phone. Only the seeking team sends questions."}
                    </p>
                    {required && (
                        <div className="play-question">
                            <strong>
                                Randomize · {required.label} is next
                            </strong>
                            <button
                                type="button"
                                className="secondary compact"
                                onClick={() => {
                                    const choice = prepare(required, context);
                                    if ("fill" in choice)
                                        dispatch({
                                            type: "fill",
                                            fill: choice.fill,
                                            catalogId: required.id,
                                        });
                                }}
                            >
                                Load replacement
                            </button>
                        </div>
                    )}
                    <div
                        className="play-kinds"
                        role="radiogroup"
                        aria-label="Question type"
                    >
                        {KINDS.map((kind) => (
                            <button
                                key={kind}
                                type="button"
                                role="radio"
                                aria-checked={draft.kind === kind}
                                className="play-chip"
                                onClick={() => edit({ type: "kind", kind })}
                            >
                                {KIND_LABEL[kind]}
                            </button>
                        ))}
                    </div>
                    <div
                        ref={editor}
                        className="play-draft"
                        role="group"
                        aria-label="Edit question"
                        tabIndex={-1}
                    >
                        <Fields
                            draft={draft}
                            edit={edit}
                            analysis={analysis}
                            placesStatus={placesStatus}
                            board={board}
                            atlas={atlas}
                            locating={locating}
                            onLocate={onLocate}
                        />
                    </div>
                    {official && (
                        <p className="play-muted small">
                            {official.label} ·{" "}
                            {drawText(official.id, exchanges)}
                        </p>
                    )}
                    <div className="play-question" aria-live="polite">
                        {text ? (
                            <>
                                <p className="play-question__text">
                                    {text.text}
                                </p>
                                {text.hint ? (
                                    <p className="play-muted small">
                                        {text.hint}
                                    </p>
                                ) : null}
                            </>
                        ) : (
                            <>
                                <p className="play-hint is-warning">
                                    {problem}
                                </p>
                                {draft.kind === "manual" &&
                                    (official?.family === "matching" ||
                                        official?.family === "measuring") &&
                                    draft.text.includes("___") && (
                                        <button
                                            type="button"
                                            className="secondary compact"
                                            onClick={() =>
                                                edit({
                                                    type: "text",
                                                    text: `${official.label} · Can you confirm there is no qualifying target inside this game?`,
                                                })
                                            }
                                        >
                                            Ask about a missing target
                                        </button>
                                    )}
                                {draft.kind === "tentacles" &&
                                    draft.source === "nearby" &&
                                    parseMiles(draft.miles) !== null && (
                                        <button
                                            type="button"
                                            className="secondary compact"
                                            onClick={() =>
                                                dispatch({
                                                    type: "fill",
                                                    catalogId: draft.catalogId,
                                                    fill: manualTentacle(
                                                        draft.category,
                                                        draft.miles,
                                                    ),
                                                })
                                            }
                                        >
                                            Ask manually
                                        </button>
                                    )}
                            </>
                        )}
                        {missingData ? (
                            <p className="play-hint">{missingData}</p>
                        ) : null}
                    </div>
                    {question ? (
                        <OutcomeButtons
                            question={question}
                            preview={preview}
                            outcome={outcome}
                            onPick={(next) =>
                                dispatch({ type: "outcome", outcome: next })
                            }
                        />
                    ) : null}
                    {question && outcome !== null ? (
                        <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                                dispatch({ type: "save", question, outcome })
                            }
                        >
                            Save trial
                        </button>
                    ) : null}
                </section>
                <section
                    className="play-section"
                    aria-labelledby="trials-title"
                >
                    <div className="play-row">
                        <h2 id="trials-title">
                            Saved trials{" "}
                            <span className="num">({plan.trials.length})</span>
                        </h2>
                        <label className="play-check">
                            <input
                                type="checkbox"
                                checked={plan.confirmedOnly}
                                onChange={(event) =>
                                    dispatch({
                                        type: "confirmedOnly",
                                        on: event.target.checked,
                                    })
                                }
                            />
                            Show confirmed map
                        </label>
                    </div>
                    {plan.trials.length === 0 ? (
                        <p className="play-muted small">
                            Pick an answer above and save it to compare or
                            combine questions.
                        </p>
                    ) : (
                        <ul className="play-trials">
                            {plan.trials.map((trial) => {
                                const described = describe(
                                    trial.question,
                                    atlas,
                                );
                                const count = preview.trialCounts.get(trial.id);
                                return (
                                    <li
                                        key={trial.id}
                                        data-off={trial.on ? undefined : ""}
                                    >
                                        <p className="play-trials__text">
                                            {described.text}
                                        </p>
                                        <p className="play-muted small">
                                            If{" "}
                                            {outcomeLabel(
                                                trial.question,
                                                trial.outcome,
                                            )}
                                            {count === undefined
                                                ? ""
                                                : ` · ${formatCount(count)} zones`}
                                        </p>
                                        <div className="play-trials__tools">
                                            <label className="play-check">
                                                <input
                                                    type="checkbox"
                                                    checked={trial.on}
                                                    onChange={() =>
                                                        dispatch({
                                                            type: "toggle",
                                                            id: trial.id,
                                                        })
                                                    }
                                                />
                                                On map
                                            </label>
                                            <button
                                                type="button"
                                                className="secondary compact"
                                                onClick={() =>
                                                    dispatch({
                                                        type: "reopen",
                                                        id: trial.id,
                                                        atlas,
                                                    })
                                                }
                                            >
                                                Edit
                                            </button>
                                            {seeker &&
                                            !sendBlocked &&
                                            canAsk(
                                                trial.question,
                                                exchanges,
                                                board.setup.size,
                                            ) ? (
                                                <button
                                                    type="button"
                                                    className="secondary compact"
                                                    aria-disabled={
                                                        sending
                                                            ? true
                                                            : undefined
                                                    }
                                                    onClick={() => {
                                                        if (!sending)
                                                            onSend(
                                                                trial.question,
                                                            );
                                                    }}
                                                >
                                                    Send
                                                    <span className="sr-only">
                                                        {" "}
                                                        this question
                                                    </span>
                                                </button>
                                            ) : null}
                                            <button
                                                type="button"
                                                className="icon-button"
                                                aria-label="Remove trial"
                                                onClick={() =>
                                                    dispatch({
                                                        type: "discard",
                                                        id: trial.id,
                                                    })
                                                }
                                            >
                                                <X aria-hidden size={18} />
                                            </button>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
                {answers ? (
                    <EvidenceList answers={answers} atlas={atlas} />
                ) : null}
            </div>
            {seeker ? (
                <footer className="play-foot">
                    <Action
                        label="Send question"
                        runningLabel="Sending…"
                        running={sending}
                        blocked={
                            sendBlocked ??
                            problem ??
                            (question &&
                            !canAsk(question, exchanges, board.setup.size)
                                ? required
                                    ? "Load the replacement question first."
                                    : "Choose an available question from the catalog."
                                : null)
                        }
                        onRun={() => {
                            if (question) onSend(question);
                        }}
                    />
                </footer>
            ) : null}
        </>
    );
}
