import { LoaderCircle, MapPinned, Search, TrainFront } from "lucide-react";
import {
    type ReactNode,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";

import { SIZE_GUIDANCE } from "@/live/board";
import type { PlayDay, SuggestionMethod } from "@/live/plan";
import { dayHours } from "@/live/setup/DayFields";
import {
    formatCount,
    formatDate,
    sameRing,
    searchStops,
    type SetupState,
    SIZE_LABEL,
    type SuggestAction,
} from "@/live/setup/draft";
import {
    type GameDraft,
    staleReasons,
    trialDay,
    usedSuggestion,
} from "@/live/setup/game-draft";
import { sentenceList } from "@/live/setup/GameTab";
import { spacedStops } from "@/live/setup/spacing";
import type { Found } from "@/live/setup/start-plan";
import { describe } from "@/live/setup/StopPicker";
import type { Sample, Start } from "@/live/setup/suggest";
import {
    findStops,
    planSuggestion,
    type SuggestForm,
} from "@/live/setup/suggest-request";
import { StartStar } from "@/live/StartStar";
import { StopGlyph } from "@/live/StopGlyph";
import type { Catalog, DayStop, TransitRoute } from "@/live/transit";

interface Ready {
    status: "ready";
    kept: number;
    action: SuggestAction;
}
interface SpacedRun extends Ready {
    method: "spaced";
    available: number;
}
interface TravelRun extends Ready {
    method: "travel";
    start: Start;
    suggestion: Found;
    view: "reach" | "stops";
}
export type SuggestRun =
    | { status: "idle" | "working" | "unavailable" | "empty" }
    | SpacedRun
    | TravelRun;

const METHODS: { start: SuggestionMethod; label: string }[] = [
    { start: "spaced", label: "Spaced Rail + Bus" },
    { start: "varied", label: "Different starts" },
    { start: "fixed", label: "One start" },
];

const VIEWS = [
    { view: "reach", label: "All in reach" },
    { view: "stops", label: "Hiding stops" },
] as const;

const clock = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
});

function formatTime(minutes: number): string {
    return clock.format(minutes * 60_000);
}

function Trips({
    samples,
    pool,
}: {
    samples: readonly Sample[];
    pool: number;
}) {
    const missed = samples.filter(
        ({ reachedCount }) => reachedCount === 0,
    ).length;
    return (
        <details className="trips">
            <summary>
                See the {formatCount(samples.length)} trips we tried
                {missed > 0 ? (
                    <>
                        {" · "}
                        <span className="is-danger">
                            {formatCount(missed)} reached no stops
                        </span>
                    </>
                ) : null}
            </summary>
            <table>
                <caption>
                    Across all trips, {formatCount(pool)}{" "}
                    {pool === 1 ? "stop was" : "stops were"} within reach before
                    the limit. Estimated counts below cover the suggested list
                    only. Departures are in Denver time.
                </caption>
                <thead>
                    <tr>
                        <th scope="col">Start</th>
                        <th scope="col">Leaves</th>
                        <th scope="col">Stops</th>
                    </tr>
                </thead>
                <tbody>
                    {samples.map(
                        ({ origin, departureMinutes, reachedCount }) => (
                            <tr key={`${origin.id} ${departureMinutes}`}>
                                <th scope="row">{origin.name}</th>
                                <td>{formatTime(departureMinutes)}</td>
                                <td
                                    className={
                                        reachedCount ? undefined : "is-danger"
                                    }
                                >
                                    {formatCount(reachedCount)}
                                </td>
                            </tr>
                        ),
                    )}
                </tbody>
            </table>
        </details>
    );
}

function ViewPicker({
    view,
    inReach,
    hiding,
    onView,
}: {
    view: TravelRun["view"];
    inReach: number;
    hiding: number;
    onView: (view: TravelRun["view"]) => void;
}) {
    return (
        <fieldset className="field">
            <legend className="sr-only">Stops on the map</legend>
            <div className="segmented reach-views">
                {VIEWS.map((option) => (
                    <label key={option.view}>
                        <input
                            type="radio"
                            name="suggest-view"
                            checked={view === option.view}
                            onChange={() => onView(option.view)}
                        />
                        <span>
                            {option.label} (
                            {formatCount(
                                option.view === "reach" ? inReach : hiding,
                            )}
                            )
                        </span>
                    </label>
                ))}
            </div>
            <p className="help">
                {view === "reach"
                    ? "Green dots are for travel only."
                    : "Only these stops count for hiding."}
            </p>
        </fieldset>
    );
}

function CheckService({ onService }: { onService: () => void }) {
    return (
        <button
            type="button"
            className="secondary tinted"
            id="suggest-service"
            onClick={onService}
        >
            <TrainFront aria-hidden size={18} />
            Check service
        </button>
    );
}

const keptText = (kept: number) =>
    ` The map also keeps ${formatCount(kept)} extra ${kept === 1 ? "stop" : "stops"} you added.`;

function SpacedList({
    run: { action, available, kept },
    onService,
    children,
}: {
    run: SpacedRun;
    onService: () => void;
    children: ReactNode;
}) {
    const all = action.stopIds.length === available;
    return (
        <section className="reach num" aria-label="Suggested stops">
            <p>
                Reach a listed stop before hiding time ends. Take any RTD route,
                walk or run.
            </p>
            {all && <p>This list includes every eligible stop.</p>}
            {kept > 0 && (
                <p>
                    The total includes {formatCount(kept)}{" "}
                    {kept === 1 ? "stop" : "stops"} you added.
                </p>
            )}
            {children}
            <CheckService onService={onService} />
            <p className="help">
                {action.routeIds.length > 0 &&
                    "Using these stops also selects every RTD route. "}
                Reach estimates trips without changing this list.
            </p>
        </section>
    );
}

function Reach({
    run,
    minutes,
    onRun,
    onService,
    children,
}: {
    run: TravelRun;
    minutes: string;
    onRun: (run: SuggestRun) => void;
    onService: () => void;
    children: ReactNode;
}) {
    const { start, suggestion, kept, action } = run;
    const { ids, reachableCandidateCount, reach: all, proposal } = suggestion;
    const runOnlyIds = new Set(all?.runOnlyIds);
    const byRun = ids.filter((id) => runOnlyIds.has(id)).length;
    const samples = [...suggestion.samples].sort(
        (a, b) => a.reachedCount - b.reachedCount,
    );
    const min = samples[0].reachedCount;
    const max = samples[samples.length - 1].reachedCount;
    const total = formatCount(ids.length);
    const range =
        min === max
            ? formatCount(max)
            : `${formatCount(min)} to ${formatCount(max)}`;
    const reach =
        min === ids.length
            ? ids.length === 1
                ? "the suggested stop"
                : `all ${total} suggested stops`
            : `${range} of the ${total} suggested ${ids.length === 1 ? "stop" : "stops"}`;
    const inReach = all ? all.rideIds.length + all.runOnlyIds.length : 0;
    const reached = proposal
        ? `${formatCount(inReach)} ${inReach === 1 ? "stop" : "stops"}`
        : reach;
    return (
        <section
            className="reach num"
            aria-label={proposal ? "Suggested border" : "Suggested stops"}
        >
            {proposal ? (
                <ViewPicker
                    view={run.view}
                    inReach={inReach}
                    hiding={ids.length + kept}
                    onView={(view) => onRun({ ...run, view })}
                />
            ) : null}
            <p>
                {start.kind === "fixed"
                    ? `Leaving ${start.stop.name} at ${formatTime(start.departureMinutes)} Denver time, hiders could reach ${reached} in ${minutes} min.`
                    : `Hiders could reach ${reached} in ${minutes} min, depending on where and when they start.`}
                {proposal &&
                    ` This border keeps ${total} of them as hiding stops and leaves ${formatCount(proposal.reachableOutside)} outside.`}
                {byRun > 0 &&
                    ` ${formatCount(byRun)} suggested ${byRun === 1 ? "stop needs" : "stops need"} a final run.`}
                {kept > 0 && keptText(kept)}
                {proposal &&
                    proposal.addedOutside > 0 &&
                    ` ${formatCount(proposal.addedOutside)} ${proposal.addedOutside === 1 ? "stop you added is" : "stops you added are"} outside this border.`}
            </p>
            {proposal &&
            !proposal.border.corners.some((corner) => corner.roads.length) ? (
                <p className="help">
                    No points snapped to roads. Use Edit border to adjust the
                    straight edges.
                </p>
            ) : null}
            {children}
            <CheckService onService={onService} />
            {start.kind === "varied" ? (
                <Trips samples={samples} pool={reachableCandidateCount} />
            ) : null}
            {start.kind === "fixed" ? (
                <p className="help">
                    Open Reach to compare departure times with and without a
                    final run.
                </p>
            ) : null}
            <p className="help">
                {action.routeIds.length > 0 &&
                    "Using these stops also selects every RTD route. "}
                Times come from RTD’s published schedule. They leave out delays,
                closures and your walking route.
            </p>
        </section>
    );
}

function StartPicker({
    stops,
    chosen,
    routeById,
    blocked,
    onChoose,
}: {
    stops: readonly DayStop[];
    chosen?: DayStop;
    routeById: ReadonlyMap<string, TransitRoute>;
    blocked?: string;
    onChoose: (id: string | null) => void;
}) {
    const [query, setQuery] = useState("");
    const field = useRef<HTMLInputElement>(null);
    const results = useMemo(() => searchStops(stops, query, 8), [stops, query]);
    const label = (stop: DayStop) => (
        <>
            <StopGlyph mode={stop.mode} />
            <span>
                <span className="stop-row__name">{stop.name}</span>
                <span className="stop-row__meta">
                    {describe(stop, routeById)}
                </span>
            </span>
        </>
    );
    if (chosen)
        return (
            <div className="stop-row">
                <div className="stop-row__main">{label(chosen)}</div>
                <button
                    type="button"
                    className="secondary compact"
                    id="suggest-start"
                    onClick={() => {
                        onChoose(null);
                        requestAnimationFrame(() => field.current?.focus());
                    }}
                >
                    Change<span className="sr-only"> starting stop</span>
                </button>
            </div>
        );
    return (
        <div>
            <label className="search-field">
                <Search aria-hidden size={18} />
                <input
                    ref={field}
                    id="suggest-start"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Station or stop name"
                    aria-label="Search starting stops"
                    aria-describedby={blocked}
                    autoComplete="off"
                    enterKeyHint="search"
                />
            </label>
            {results.length > 0 ? (
                <ul className="stop-list" aria-label="Matching starts">
                    {results.map((stop) => (
                        <li key={stop.id} className="stop-row">
                            <button
                                type="button"
                                className="stop-row__main"
                                onClick={() => {
                                    onChoose(stop.id);
                                    requestAnimationFrame(() =>
                                        document
                                            .getElementById("suggest-start")
                                            ?.focus(),
                                    );
                                }}
                            >
                                {label(stop)}
                            </button>
                        </li>
                    ))}
                </ul>
            ) : query.trim().length >= 2 ? (
                <p className="empty">
                    No stop with service that day matches that name.
                </p>
            ) : null}
        </div>
    );
}

export function SuggestPanel({
    catalog,
    state,
    day,
    covered,
    stops,
    form,
    run,
    summary,
    toggle,
    stopCard,
    onForm,
    onField,
    onRun,
    onApply,
    onService,
    onCancel,
}: {
    catalog: Catalog;
    state: SetupState;
    day: PlayDay;
    covered: boolean;
    stops: readonly DayStop[];
    form: SuggestForm;
    run: SuggestRun;
    summary: ReactNode;
    toggle: ReactNode;
    stopCard: ReactNode;
    onForm: (form: SuggestForm) => void;
    onField: (id: string) => void;
    onRun: (run: SuggestRun) => void;
    onApply: () => void;
    onService: () => void;
    onCancel: () => void;
}) {
    const { draft } = state;
    const trial = useMemo(() => trialDay(day, form), [day, form]);
    const plan = useMemo(
        () => planSuggestion(catalog, state, form, trial ?? undefined),
        [catalog, state, form, trial],
    );
    const job = useRef<AbortController>(null);
    useEffect(() => () => job.current?.abort(), [form]);

    const planning = form.mode === "fromStart";
    const ready = run.status === "ready";
    const working = run.status === "working";
    const title = useRef<HTMLHeadingElement>(null);
    const counts = useRef<HTMLDivElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    useEffect(() => title.current?.focus(), []);
    useEffect(() => {
        if (covered) return;
        const onKey = (event: KeyboardEvent) => {
            if (
                event.key === "Escape" &&
                !event.defaultPrevented &&
                !(event.target instanceof HTMLInputElement)
            )
                onCancel();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [covered, onCancel]);
    useEffect(() => {
        if (!ready) return;
        scroller.current?.scrollTo(0, 0);
        counts.current?.focus();
    }, [ready]);

    const change = (edit: Partial<SuggestForm>) => onForm({ ...form, ...edit });

    function changeMethod(start: SuggestionMethod) {
        if (start === "spaced") {
            change({ start, startId: draft.startStopId ?? null });
        } else {
            change({ start });
        }
    }

    async function find() {
        if (!plan.ok) return onField(`suggest-${plan.field}`);
        const { routeIds, kept } = plan;
        if (plan.method === "spaced") {
            const stopIds = spacedStops(plan.input);
            return onRun({
                status: "ready",
                method: "spaced",
                available: plan.input.candidates.length,
                kept,
                action: { type: "suggest", stopIds, routeIds },
            });
        }
        const { request } = plan;
        const { start } = request.input;
        const controller = new AbortController();
        job.current = controller;
        onRun({ status: "working" });
        const suggestion = await findStops(request, controller.signal).catch(
            () => null,
        );
        if (controller.signal.aborted) return;
        if (!suggestion) return onRun({ status: "unavailable" });
        if (!suggestion.ids.length) return onRun({ status: "empty" });
        const { proposal } = suggestion;
        onRun({
            status: "ready",
            method: "travel",
            start,
            suggestion,
            kept: kept - (proposal?.addedOutside ?? 0),
            view: proposal ? "reach" : "stops",
            action: {
                type: "suggest",
                stopIds: suggestion.ids,
                routeIds,
                ...(proposal && { border: proposal.border }),
            },
        });
    }

    const messageId = useId();
    const noMatch = form.chosenRoutesOnly
        ? `No hiding stop on your selected routes is in reach within ${draft.hidingMinutes} min. Try all routes or another start.`
        : `No eligible hiding stop is in reach within ${draft.hidingMinutes} min. Change the start or allow more hiding time.`;
    const failure =
        run.status === "unavailable"
            ? "Couldn't work out stops from the RTD schedule. Check your connection and try again."
            : run.status === "empty"
              ? noMatch
              : null;
    const note = plan.ok
        ? working
            ? "Checking the RTD schedule. This can take a moment."
            : null
        : trial && plan.field === "time"
          ? `Hiders need to leave during your hours, ${dayHours(day)}.`
          : plan.text;
    const blockedBy = (field: string) =>
        !plan.ok && plan.field === field ? messageId : undefined;
    const [min, max] = SIZE_GUIDANCE[draft.size].stops;
    const stopNamed = (id: string | null | undefined) =>
        stops.find((stop) => stop.id === id);
    const chosen =
        form.start === "varied" ? undefined : stopNamed(form.startId);
    const gameStart = stopNamed(draft.startStopId);
    const startText =
        planning && chosen
            ? `Both teams will see ${chosen.name} as the start.`
            : chosen && chosen.id !== gameStart?.id
              ? `If you use these stops, ${chosen.name} becomes the start both teams see.`
              : gameStart &&
                `${gameStart.name} ${form.start === "fixed" ? "is" : "stays"} the start both teams see.`;
    const startNote = startText ? (
        <p className="start-note" role="status">
            <StartStar />
            {startText}
        </p>
    ) : null;

    return (
        <section className="suggest" aria-labelledby="suggest-title">
            <div className="panel-head">
                <div>
                    <h2 id="suggest-title" ref={title} tabIndex={-1}>
                        {planning ? "Plan from start" : "Suggest stops"}
                    </h2>
                    {ready ? (
                        <div ref={counts} tabIndex={-1}>
                            {summary}
                        </div>
                    ) : null}
                </div>
                {toggle}
            </div>
            {stopCard}
            <div className="panel-scroll" ref={scroller}>
                <div className="game-tab">
                    {!ready ? null : run.method === "spaced" ? (
                        <SpacedList run={run} onService={onService}>
                            {startNote}
                        </SpacedList>
                    ) : (
                        <Reach
                            run={run}
                            minutes={draft.hidingMinutes}
                            onRun={onRun}
                            onService={onService}
                        >
                            {startNote}
                        </Reach>
                    )}
                    <fieldset className="field">
                        <legend>
                            {planning
                                ? "Where you meet each round"
                                : "How to pick stops"}
                        </legend>
                        {planning ? null : (
                            <div className="segmented">
                                {METHODS.map(({ start, label }) => (
                                    <label
                                        key={start}
                                        className={
                                            start === "spaced"
                                                ? "is-wide"
                                                : undefined
                                        }
                                    >
                                        <input
                                            type="radio"
                                            name="suggest-from"
                                            checked={form.start === start}
                                            onChange={() => changeMethod(start)}
                                        />
                                        <span>{label}</span>
                                    </label>
                                ))}
                            </div>
                        )}
                        {form.start === "spaced" ? (
                            <p className="help">
                                Starts with rail stations, then fills the widest
                                gaps with rail or bus. It doesn’t depend on
                                where or when hiders start.
                            </p>
                        ) : form.start === "varied" ? (
                            <p className="help">
                                Lists only stops that sample trips can reach.
                                For role swaps, try starts across the map on{" "}
                                {formatDate(day.date)}, {dayHours(day)} Denver
                                time.
                            </p>
                        ) : (
                            <>
                                {planning ? null : (
                                    <p className="help">
                                        Lists only stops in reach from where
                                        hiders start.
                                    </p>
                                )}
                                <StartPicker
                                    stops={stops}
                                    chosen={chosen}
                                    routeById={catalog.routeById}
                                    blocked={blockedBy("start")}
                                    onChoose={(startId) => change({ startId })}
                                />
                            </>
                        )}
                        {planning && !chosen ? (
                            <p className="help">
                                Search or tap a stop on the map and choose Use
                                as start.
                            </p>
                        ) : null}
                        {ready ? null : startNote}
                        {planning && !ready ? (
                            <p className="help">
                                Preview a new border using stops across RTD. You
                                can edit it afterward.
                            </p>
                        ) : null}
                    </fieldset>
                    {form.start === "fixed" ? (
                        <div className="field">
                            <label htmlFor="suggest-time">Leaving at</label>
                            <input
                                id="suggest-time"
                                type="time"
                                value={form.time}
                                aria-invalid={
                                    blockedBy("time") ? true : undefined
                                }
                                aria-describedby={blockedBy("time")}
                                onChange={(event) =>
                                    change({ time: event.target.value })
                                }
                            />
                            <p className="help">
                                Use Denver time. This is also when your game
                                starts on {formatDate(day.date)}.
                            </p>
                            <p className="help">
                                The estimate includes a final run of up to half
                                a mile at 12 minutes a mile. You can run
                                farther.
                            </p>
                        </div>
                    ) : null}
                    <div className="field">
                        <label htmlFor="suggest-limit">Stop limit</label>
                        <div className="unit-input">
                            <input
                                id="suggest-limit"
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                value={form.limit}
                                aria-invalid={
                                    blockedBy("limit") ? true : undefined
                                }
                                aria-describedby={blockedBy("limit")}
                                onChange={(event) =>
                                    change({ limit: event.target.value })
                                }
                            />
                            <span aria-hidden="true">stops</span>
                        </div>
                        <p className="help num">
                            {SIZE_LABEL[draft.size]} guide {min}–{max}
                        </p>
                    </div>
                    <div className="field">
                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={form.chosenRoutesOnly}
                                onChange={(event) =>
                                    change({
                                        chosenRoutesOnly: event.target.checked,
                                    })
                                }
                            />
                            Only use my selected routes
                        </label>
                        <p className="help">
                            {form.chosenRoutesOnly
                                ? "Stops come from the routes you selected."
                                : "Stops come from every RTD route running that day. This replaces your route selection."}{" "}
                            Players can still ride any RTD line, even past the
                            border.
                        </p>
                    </div>
                </div>
            </div>
            <footer className="panel-foot">
                {failure ? (
                    <p
                        key="failure"
                        className="foot-message is-error"
                        role="alert"
                    >
                        {failure}
                    </p>
                ) : note ? (
                    <p
                        key="note"
                        className={`foot-message${plan.ok ? " muted" : ""}`}
                        id={messageId}
                        role="status"
                    >
                        {note}
                    </p>
                ) : null}
                <div className="foot-actions">
                    <button
                        type="button"
                        className="secondary"
                        onClick={onCancel}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="primary"
                        disabled={working}
                        data-blocked={plan.ok ? undefined : ""}
                        aria-describedby={plan.ok ? undefined : messageId}
                        onClick={() => (ready ? onApply() : void find())}
                    >
                        {working ? (
                            <>
                                <LoaderCircle
                                    aria-hidden
                                    size={18}
                                    className="spin"
                                />
                                Finding stops…
                            </>
                        ) : ready ? (
                            planning ? (
                                "Use border and stops"
                            ) : (
                                "Use these stops"
                            )
                        ) : run.status === "unavailable" ? (
                            "Try again"
                        ) : planning ? (
                            "Preview border"
                        ) : (
                            "Find stops"
                        )}
                    </button>
                </div>
            </footer>
        </section>
    );
}

export function SuggestStatus({
    game,
    onSuggest,
    onUndo,
}: {
    game: GameDraft;
    onSuggest: () => void;
    onUndo: () => void;
}) {
    const { suggested, size, border, startStopId } = game.setup.draft;
    const changes = staleReasons(game);
    const restored = ["routes", "stops"];
    if (suggested && !sameRing(suggested.before.border.ring, border.ring))
        restored.unshift("border");
    if (suggested && suggested.before.startStopId !== startStopId)
        restored.push("start");
    const startBefore = usedSuggestion(game)?.startBefore;
    if (startBefore !== undefined && startBefore !== game.hours.start)
        restored.push("start time");
    return (
        <div
            className="suggest-status"
            data-outdated={changes.length ? "" : undefined}
        >
            <p>
                {!suggested
                    ? `Spread up to ${SIZE_GUIDANCE[size].stops[1]} rail and bus hiding stops across your border.`
                    : changes.length
                      ? `Suggested stops are out of date. You changed the ${sentenceList(changes)}. No new stops were added.`
                      : `Using suggested stops. Undo brings back your earlier ${sentenceList(restored)}.`}
            </p>
            <div className="button-row">
                <button
                    type="button"
                    className="secondary tinted"
                    id="setup-suggest"
                    onClick={onSuggest}
                >
                    <MapPinned aria-hidden size={18} />
                    {suggested ? "Suggest again" : "Suggest stops"}
                </button>
                {suggested ? (
                    <button
                        type="button"
                        className="secondary"
                        onClick={onUndo}
                    >
                        Undo<span className="sr-only"> suggested stops</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
