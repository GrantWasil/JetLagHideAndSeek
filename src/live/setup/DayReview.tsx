import "@/live/setup.css";
import "./days.css";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronDown, ChevronUp, LoaderCircle, Search } from "lucide-react";
import {
    type ReactNode,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";

import { type Board, countByMode } from "@/live/board";
import { GameMap, useMapFocus } from "@/live/GameMap";
import { type StopState, useInspection } from "@/live/inspection";
import type { DayInput, PlayDay } from "@/live/plan";
import { searchStops } from "@/live/play/stops";
import { useBackToClose } from "@/live/session/useBackToClose";
import {
    approvedDays,
    type ReviewAction,
    reviewDays,
    type ReviewGame,
    type ReviewState,
    searchDay,
    startReview,
} from "@/live/setup/day-review";
import { dayHours } from "@/live/setup/DayFields";
import { formatCount } from "@/live/setup/draft";
import { describe } from "@/live/setup/StopPicker";
import { StartStar } from "@/live/StartStar";
import { StopCard } from "@/live/StopCard";
import { StopGlyph } from "@/live/StopGlyph";
import {
    serviceDay,
    type TransitRoute,
    type TransitStop,
} from "@/live/transit";

const ACCEPT = { create: "Use these stops", settings: "Review change" };

const STOP_TEXT = {
    in: "In the game",
    excluded: "Excluded",
    filtered: "Not in the game this day",
};

const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
});

const NO_STOPS: readonly TransitStop[] = [];

const byName = new Intl.Collator("en", { numeric: true });

function railFirst(a: TransitStop, b: TransitStop): number {
    if (a.mode !== b.mode) return a.mode === "rail" ? -1 : 1;
    return byName.compare(a.name, b.name);
}

function PickedStops({
    stops,
    routeById,
    onShow,
}: {
    stops: readonly TransitStop[];
    routeById: ReadonlyMap<string, TransitRoute>;
    onShow: (stop: TransitStop) => void;
}) {
    const [query, setQuery] = useState("");
    const [limit, setLimit] = useState(20);
    const sorted = useMemo(() => [...stops].sort(railFirst), [stops]);
    const found = query.trim()
        ? searchStops(sorted, routeById, query, limit + 1)
        : sorted.slice(0, limit + 1);
    return (
        <div>
            <label className="search-field">
                <Search aria-hidden size={18} />
                <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") setQuery("");
                    }}
                    placeholder="Stop name or route, like Union or W"
                    aria-label="Search this day's stops"
                    autoComplete="off"
                    enterKeyHint="search"
                />
            </label>
            {found.length > 0 ? (
                <ul className="stop-list" aria-label="This day's stops">
                    {found.slice(0, limit).map((stop) => (
                        <li key={stop.id} className="stop-row">
                            <button
                                type="button"
                                className="stop-row__main"
                                onClick={(event) => {
                                    event.currentTarget.focus({
                                        preventScroll: true,
                                    });
                                    onShow(stop);
                                }}
                            >
                                <StopGlyph mode={stop.mode} />
                                <span>
                                    <span className="stop-row__name">
                                        {stop.name}
                                    </span>
                                    <span className="stop-row__meta">
                                        {describe(stop, routeById)}
                                    </span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="empty">No stop this day matches that.</p>
            )}
            {found.length > limit ? (
                <button
                    type="button"
                    className="secondary compact day-review__more"
                    onClick={() => setLimit((n) => n + 50)}
                >
                    More stops
                </button>
            ) : null}
        </div>
    );
}

export function DayReview({
    purpose,
    onBack,
    onApprove,
    disabled = false,
    error,
    scheduleChanged,
    renderService,
    ...game
}: ReviewGame & {
    purpose: "create" | "settings";
    onBack: () => void;
    onApprove: (approved: DayInput[]) => void;
    disabled?: boolean;
    error?: string;
    scheduleChanged?: boolean;
    renderService?: (
        day: PlayDay,
        board: Board,
        onClose: () => void,
    ) => ReactNode;
}) {
    const { catalog, template } = game;
    const [state, dispatch] = useReducer(
        (current: ReviewState, action: ReviewAction) =>
            reviewDays(game, current, action),
        game,
        startReview,
    );
    const { days, at, stage } = state;
    const day = days[at];
    const { date } = day;
    const board = stage.status === "ready" ? stage.board : undefined;
    const searching = stage.status === "searching";

    useEffect(() => {
        if (stage.status !== "searching") return;
        const { request } = stage;
        return searchDay(request, (suggestion) =>
            dispatch({ type: "found", request, suggestion }),
        );
    }, [stage]);

    const [expanded, setExpanded] = useState(false);
    const [checkingService, setCheckingService] = useState(false);
    const [opener] = useState(() => document.activeElement);
    const [focusRequest, focusOn] = useMapFocus();
    const title = useRef<HTMLHeadingElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const serviceButton = useRef<HTMLButtonElement>(null);
    const titleId = useId();
    const problemId = useId();

    const focusTitle = useCallback(() => {
        scroller.current?.scrollTo(0, 0);
        title.current?.focus({ preventScroll: true });
    }, []);
    useEffect(focusTitle, [focusTitle, date]);

    const start = useMemo(
        () => catalog.stops.find((stop) => stop.id === template.startStopId),
        [catalog, template.startStopId],
    );
    const pickedIds = useMemo(
        () => new Set(board?.stops.map((stop) => stop.id)),
        [board],
    );
    const stopById = useMemo(
        () =>
            new Map<string, TransitStop>(
                board &&
                    serviceDay(catalog, date).stops.map((stop) => [
                        stop.id,
                        stop,
                    ]),
            ),
        [catalog, date, board],
    );
    const stateOf = useCallback(
        (id: string): StopState => {
            if (pickedIds.has(id)) return "in";
            return template.excludedStopIds.includes(id) ? "excluded" : "out";
        },
        [pickedIds, template.excludedStopIds],
    );
    const inspection = useInspection({
        feedVersion: catalog.feedVersion,
        date,
        catalog,
        stopById,
        routeById: catalog.routeById,
        stateOf,
        scope: date,
    });
    const { stop: inspected, line } = inspection;

    function inspect(stop: TransitStop) {
        inspection.inspect(stop);
        setExpanded(false);
        focusOn({ ...stop, onlyIfOffscreen: true });
    }

    function closeService() {
        setCheckingService(false);
        requestAnimationFrame(() => serviceButton.current?.focus());
    }

    function leaveDay() {
        if (at > 0) dispatch({ type: "back" });
        else onBack();
    }

    function closeOneLevel() {
        if (checkingService) closeService();
        else if (inspected) inspection.dismiss();
        else leaveDay();
    }
    useBackToClose(true, closeOneLevel);

    function proceed() {
        if (stage.status === "unavailable") {
            dispatch({ type: "retry" });
            focusTitle();
            return;
        }
        const approved = approvedDays(state);
        if (approved) onApprove(approved);
        else dispatch({ type: "next" });
    }

    const counts = board && countByMode(board.stops);
    const problem =
        stage.status === "blocked"
            ? stage.text
            : stage.status === "unavailable"
              ? "Couldn’t work out stops from the RTD schedule. Check your connection and try again."
              : null;
    const several = days.length > 1;
    const inspectedState = inspected && stateOf(inspected.id);
    const inspectedStatus =
        inspectedState === "in" || inspectedState === "excluded"
            ? inspectedState
            : "filtered";

    return (
        <Dialog.Root open>
            <Dialog.Portal>
                <Dialog.Content
                    className="day-review"
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        focusTitle();
                    }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        if (opener instanceof HTMLElement) opener.focus();
                    }}
                    onEscapeKeyDown={(event) => {
                        event.preventDefault();
                        if (event.target instanceof HTMLInputElement) return;
                        closeOneLevel();
                    }}
                >
                    <div
                        className="setup"
                        data-expanded={expanded ? "" : undefined}
                        data-inspecting={inspected ? "" : undefined}
                        inert={checkingService}
                    >
                        <header className="setup-top">
                            <div className="setup-title">
                                <div>
                                    <Dialog.Title asChild>
                                        <h1>
                                            {several
                                                ? "Review each day"
                                                : "Review this day"}
                                        </h1>
                                    </Dialog.Title>
                                    <Dialog.Description className="num">
                                        {several
                                            ? `Day ${at + 1} of ${days.length} · `
                                            : null}
                                        {template.hidingMinutes} min to hide
                                    </Dialog.Description>
                                </div>
                            </div>
                            {several ? (
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={onBack}
                                >
                                    Edit days
                                </button>
                            ) : null}
                        </header>
                        <div className="setup-body">
                            <div className="setup-map">
                                <GameMap
                                    boundary={template.boundary}
                                    stops={board?.stops ?? NO_STOPS}
                                    selectedId={inspected?.id}
                                    radiusMiles={template.radiusMiles}
                                    onStop={inspect}
                                    onPoint={inspection.close}
                                    line={line}
                                    onCloseLine={inspection.dismiss}
                                    focusRequest={focusRequest}
                                    start={start}
                                    preview
                                />
                            </div>
                            <section
                                className="setup-panel"
                                aria-labelledby={titleId}
                            >
                                <div className="panel-head">
                                    <div>
                                        <h2
                                            id={titleId}
                                            ref={title}
                                            tabIndex={-1}
                                        >
                                            {several ? (
                                                <span className="sr-only">
                                                    Day {at + 1} of{" "}
                                                    {days.length}.{" "}
                                                </span>
                                            ) : null}
                                            {weekday.format(
                                                new Date(`${date}T12:00Z`),
                                            )}{" "}
                                            <span className="day-review__hours">
                                                {dayHours(day)}
                                            </span>
                                        </h2>
                                        <p
                                            className="summary__count num"
                                            role="status"
                                        >
                                            {counts ? (
                                                <>
                                                    <strong>
                                                        {formatCount(
                                                            counts.total,
                                                        )}
                                                    </strong>{" "}
                                                    {counts.total === 1
                                                        ? "stop"
                                                        : "stops"}{" "}
                                                    · {formatCount(counts.rail)}{" "}
                                                    rail ·{" "}
                                                    {formatCount(counts.bus)}{" "}
                                                    bus
                                                </>
                                            ) : searching ? (
                                                "Checking the RTD schedule…"
                                            ) : null}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        className="icon-button panel-toggle"
                                        aria-expanded={expanded}
                                        aria-label={
                                            expanded
                                                ? "Show more map"
                                                : "Show more stops"
                                        }
                                        onClick={() => setExpanded(!expanded)}
                                    >
                                        {expanded ? (
                                            <ChevronDown
                                                aria-hidden
                                                size={20}
                                            />
                                        ) : (
                                            <ChevronUp aria-hidden size={20} />
                                        )}
                                    </button>
                                </div>
                                {inspected ? (
                                    <StopCard
                                        stop={inspected}
                                        inspection={inspection}
                                        routeById={catalog.routeById}
                                        onPick={inspect}
                                        status={
                                            <>
                                                <p
                                                    className={`stop-status is-${inspectedStatus}`}
                                                >
                                                    {STOP_TEXT[inspectedStatus]}
                                                </p>
                                                {inspected.id === start?.id ? (
                                                    <p className="stop-status is-start">
                                                        Start for both teams
                                                    </p>
                                                ) : null}
                                            </>
                                        }
                                    />
                                ) : null}
                                <div className="panel-scroll" ref={scroller}>
                                    <div className="day-review__body">
                                        {scheduleChanged && board && (
                                            <p
                                                className="live-message"
                                                data-tone="warning"
                                            >
                                                The RTD schedule changed. This
                                                new list may undo your edits.
                                                Check stops you added or removed
                                                before saving.
                                            </p>
                                        )}
                                        {start || (board && renderService) ? (
                                            <div className="start-row">
                                                {start ? (
                                                    <>
                                                        <StartStar />
                                                        <p>
                                                            <strong>
                                                                {start.name}
                                                            </strong>
                                                            <span className="muted">
                                                                Start for both
                                                                teams
                                                            </span>
                                                        </p>
                                                    </>
                                                ) : null}
                                                {board && renderService ? (
                                                    <button
                                                        ref={serviceButton}
                                                        type="button"
                                                        className="secondary compact"
                                                        onClick={(event) => {
                                                            // Safari doesn't focus a tapped button.
                                                            event.currentTarget.focus(
                                                                {
                                                                    preventScroll:
                                                                        true,
                                                                },
                                                            );
                                                            setCheckingService(
                                                                true,
                                                            );
                                                        }}
                                                    >
                                                        Check service
                                                    </button>
                                                ) : null}
                                            </div>
                                        ) : null}
                                        {board ? (
                                            <PickedStops
                                                key={date}
                                                stops={board.stops}
                                                routeById={catalog.routeById}
                                                onShow={inspect}
                                            />
                                        ) : null}
                                    </div>
                                </div>
                                <footer className="panel-foot">
                                    {problem ? (
                                        <p
                                            id={problemId}
                                            className="foot-message is-error"
                                            role="alert"
                                        >
                                            {problem}
                                        </p>
                                    ) : null}
                                    {error ? (
                                        <p
                                            className="foot-message is-error"
                                            role="alert"
                                        >
                                            {error}
                                        </p>
                                    ) : null}
                                    <div className="foot-actions">
                                        <button
                                            type="button"
                                            className="secondary"
                                            onClick={leaveDay}
                                        >
                                            Back
                                        </button>
                                        <button
                                            type="button"
                                            className="primary"
                                            disabled={disabled || searching}
                                            aria-disabled={
                                                stage.status === "blocked"
                                                    ? true
                                                    : undefined
                                            }
                                            data-blocked={
                                                stage.status === "blocked"
                                                    ? ""
                                                    : undefined
                                            }
                                            aria-describedby={
                                                problem ? problemId : undefined
                                            }
                                            onClick={proceed}
                                        >
                                            {searching ? (
                                                <>
                                                    <LoaderCircle
                                                        aria-hidden
                                                        size={18}
                                                        className="spin"
                                                    />
                                                    Finding stops…
                                                </>
                                            ) : stage.status ===
                                              "unavailable" ? (
                                                "Try again"
                                            ) : (
                                                ACCEPT[purpose]
                                            )}
                                        </button>
                                    </div>
                                </footer>
                            </section>
                        </div>
                    </div>
                    {checkingService && board
                        ? renderService?.(day, board, closeService)
                        : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
