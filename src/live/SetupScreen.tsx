import "./setup.css";

import type * as L from "leaflet";
import {
    ChevronDown,
    ChevronLeft,
    ChevronUp,
    LoaderCircle,
    Pencil,
} from "lucide-react";
import {
    type KeyboardEvent,
    useCallback,
    useDeferredValue,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";

import {
    type Board,
    type Issue,
    previewBoard,
    type Setup,
    starterSetup,
} from "@/live/board";
import { GameMap, type LatLng, useMapFocus } from "@/live/GameMap";
import { borderStops } from "@/live/geography";
import { type StopState, useInspection } from "@/live/inspection";
import {
    createPlan,
    type DayInput,
    MAX_PICKED_STOPS,
    type PlanInput,
    type PlayDay,
} from "@/live/plan";
import {
    type Editor,
    type EditorAction,
    type EditorMode,
    editorReducer,
    finishEdit,
    startEditor,
    traceBorder,
} from "@/live/setup/border";
import { BorderBar, BorderHandles } from "@/live/setup/BorderEditor";
import { BorderTab } from "@/live/setup/BorderTab";
import type { ReviewGame } from "@/live/setup/day-review";
import { validDay } from "@/live/setup/DayFields";
import { DayReview } from "@/live/setup/DayReview";
import {
    countByRoute,
    finalSetup,
    formatArea,
    formatCount,
    formatDate,
    parseMinutes,
    parseRadius,
    previewSetup,
    reduceSetup,
    SIZE_LABEL,
    stopsInside,
    type SuggestAction,
} from "@/live/setup/draft";
import {
    type Approval,
    type GameAction,
    gameDays,
    type GameDraft,
    gameProblems,
    NAME_FIELD,
    openForm,
    reduceGame,
    sharedTemplate,
    staleReasons,
    startGame,
    trialDay,
    usedSuggestion,
} from "@/live/setup/game-draft";
import { GameTab, NAME_DAYS } from "@/live/setup/GameTab";
import { RoutePicker } from "@/live/setup/RoutePicker";
import { ServicePanel } from "@/live/setup/ServicePanel";
import { StartField } from "@/live/setup/StartField";
import {
    describe,
    SetupStopCard,
    StopPicker,
    type StopStatus,
} from "@/live/setup/StopPicker";
import type { SuggestForm } from "@/live/setup/suggest-request";
import {
    SuggestPanel,
    type SuggestRun,
    SuggestStatus,
} from "@/live/setup/SuggestPanel";
import { type SnapMode, useRoads } from "@/live/setup/use-roads";
import { StopGlyph } from "@/live/StopGlyph";
import { type Catalog, serviceDay, type TransitStop } from "@/live/transit";

export interface SetupScreenProps {
    catalog: Catalog;
    onCreate: (
        setup: Setup,
        options?: { publicName: string; plan: PlanInput },
    ) => void;
    onJoin: () => void;
    onGames?: () => void;
    creating: boolean;
    error?: string;
}

type Tab = "game" | "border" | "routes" | "stops";
const TABS: { id: Tab; label: string }[] = [
    { id: "game", label: "Game" },
    { id: "border", label: "Border" },
    { id: "routes", label: "Routes" },
    { id: "stops", label: "Stops" },
];

const gameDate = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
});

function issueText(issues: Issue[]): string | null {
    const issue = issues[0];
    if (!issue) return null;
    if (issue.path === "startStopId")
        return "The start has no service that day.";
    if (issue.code === "emptyGame")
        return "No stops are in the game. Choose a route with stops inside the border.";
    if (issue.code === "invalidBoundary")
        return "The border is not a closed shape. Edit or draw it again.";
    return "This setup no longer matches the schedule. Reload the page and try again.";
}

/**
 * A closing review goes back over its own history entry. If the confirmation
 * adds its entry before that finishes, the next Back leaves the app.
 */
function afterReviewLeavesHistory(run: () => void) {
    const finish = () => {
        window.clearTimeout(timer);
        window.removeEventListener("popstate", finish);
        run();
    };
    const timer = window.setTimeout(finish, 500);
    window.addEventListener("popstate", finish);
}

function Legend() {
    return (
        <ul className="map-legend" aria-label="Map key">
            <li>
                <StopGlyph mode="rail" />
                Rail
            </li>
            <li>
                <StopGlyph mode="bus" />
                Bus
            </li>
            <li>
                <StopGlyph mode="bus" state="excluded" />
                Excluded
            </li>
            <li>
                <svg
                    className="stop-glyph"
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                >
                    <circle cx="6" cy="6" r="2.5" className="is-dim" />
                </svg>
                Not in game
            </li>
        </ul>
    );
}

export function SetupScreen({
    catalog,
    onCreate,
    onJoin,
    onGames,
    creating,
    error,
}: SetupScreenProps) {
    const [game, dispatch] = useReducer(
        (current: GameDraft, action: GameAction) =>
            reduceGame(catalog, current, action),
        catalog,
        (source) => startGame(source),
    );
    const { setup: state } = game;
    const [form, setForm] = useState(() => openForm(game));
    const [suggesting, setSuggesting] = useState<SuggestRun | null>(null);
    const previewing = suggesting?.status === "ready";
    const shown = useMemo(
        () =>
            suggesting?.status === "ready"
                ? reduceSetup(catalog, state, suggesting.action)
                : state,
        [catalog, state, suggesting],
    );
    const { draft } = shown;
    const [review, setReview] = useState<ReviewGame | null>(null);
    const [serviceFrom, setServiceFrom] = useState<string | null>(null);
    const createButton = useRef<HTMLButtonElement>(null);
    const [refused, setRefused] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>("game");
    const [expanded, setExpanded] = useState(false);
    const [focusRequest, focusOn] = useMapFocus();
    const [editor, setEditor] = useState<Editor | null>(null);
    const [snapTo, setSnapTo] = useState<SnapMode>("highways");
    const roadsLoad = useRoads(snapTo, editor !== null);
    const { roads } = roadsLoad;
    const mapRef = useRef<L.Map | null>(null);
    const editBorder = useCallback(
        (action: EditorAction) => {
            const magnet =
                roads && mapRef.current
                    ? { roads, zoom: mapRef.current.getZoom() }
                    : null;
            setEditor(
                (current) => current && editorReducer(current, action, magnet),
            );
        },
        [roads],
    );

    const day = useMemo(
        () => serviceDay(catalog, state.lastValidDate),
        [catalog, state.lastValidDate],
    );
    const liveCorners = useDeferredValue(editor?.corners);
    const edited = liveCorners && traceBorder(liveCorners);
    const editedRing = edited?.problem === null ? edited.ring : null;
    const ring = editedRing ?? draft.border.ring;
    const preview = useMemo(
        () => previewBoard(catalog, previewSetup(catalog, shown, ring)),
        [catalog, shown, ring],
    );
    const inside = useMemo(() => stopsInside(day.stops, ring), [day, ring]);
    const insideIds = useMemo(
        () => new Set(inside.map((stop) => stop.id)),
        [inside],
    );
    const outside = useMemo(
        () => day.stops.filter((stop) => !insideIds.has(stop.id)),
        [day, insideIds],
    );
    const routeCounts = useMemo(() => countByRoute(inside), [inside]);
    const possibleIds = useMemo(
        () => new Set(preview.stops.map((stop) => stop.id)),
        [preview],
    );
    const [excludedIds, filteredIds] = useMemo(() => {
        const excluded = new Set<string>();
        const filtered = new Set<string>();
        for (const { id } of preview.excludedStops)
            (draft.excludedStopIds.has(id) ? excluded : filtered).add(id);
        return [excluded, filtered];
    }, [preview, draft.excludedStopIds]);
    const stopById = useMemo(
        () => new Map(day.stops.map((stop) => [stop.id, stop as TransitStop])),
        [day],
    );
    const pickerRoutes = useMemo(() => {
        const inactive = preview.inactiveRouteIds
            .map((id) => catalog.routeById.get(id))
            .filter((route) => route !== undefined);
        return [...day.routes, ...inactive];
    }, [catalog, day, preview.inactiveRouteIds]);
    const inactiveIds = useMemo(
        () => new Set(preview.inactiveRouteIds),
        [preview.inactiveRouteIds],
    );
    const excludedStops = useMemo(() => {
        if (!draft.excludedStopIds.size) return [];
        return catalog.stops
            .filter((stop) => draft.excludedStopIds.has(stop.id))
            .map((stop) => stopById.get(stop.id) ?? { ...stop, routeIds: [] });
    }, [catalog, draft.excludedStopIds, stopById]);

    const gameStartId = state.draft.startStopId;
    const gameStart = useMemo(() => {
        const stop = catalog.stops.find((stop) => stop.id === gameStartId);
        return stop && (stopById.get(stop.id) ?? { ...stop, routeIds: [] });
    }, [catalog, gameStartId, stopById]);
    const trialId = suggesting && form.start === "fixed" ? form.startId : null;
    const mapStart = useMemo(() => {
        const stop = stopById.get(trialId ?? gameStartId ?? "");
        return (
            stop && {
                id: stop.id,
                name: stop.name,
                lat: stop.lat,
                lng: stop.lng,
                trial: stop.id !== gameStartId,
            }
        );
    }, [stopById, trialId, gameStartId]);

    const days = gameDays(game);
    const { date, start, end } = days[0];
    const firstDay = useMemo(
        () => validDay({ date, start, end }),
        [date, start, end],
    );
    const problems = gameProblems(catalog, game);
    const [problem] = problems;
    const setup = finalSetup(catalog, shown, preview);
    const outdated = staleReasons(game).length > 0;
    const picked = usedSuggestion(game) && preview.stops.length;
    const tooMany = picked !== null && picked > MAX_PICKED_STOPS;
    const blocking = problem
        ? `${(problem.day ?? 1) > 1 ? `Day ${problem.day}: ` : ""}${problem.text}`
        : (issueText(preview.issues) ??
          (tooMany
              ? `You chose ${formatCount(picked)} stops. A day can have up to ${formatCount(MAX_PICKED_STOPS)}. Exclude some in Stops.`
              : null));
    const blocked = blocking !== null || outdated;
    const startBlocks = !problem && preview.issues[0]?.path === "startStopId";
    const fit = preview.fit;
    const sizeLabel = SIZE_LABEL[draft.size];
    const radius = parseRadius(draft.radiusMiles) ?? undefined;
    const edgeStops = useMemo(
        () => (radius ? borderStops(preview.stops, ring, radius) : []),
        [preview.stops, ring, radius],
    );

    const stateOf = useCallback(
        (id: string): StopState => {
            if (possibleIds.has(id)) return "in";
            return draft.excludedStopIds.has(id) ? "excluded" : "out";
        },
        [possibleIds, draft.excludedStopIds],
    );
    const statusOf = useCallback(
        (stop: TransitStop): StopStatus => {
            const state = stateOf(stop.id);
            if (state === "in" || state === "excluded") return state;
            if (!stopById.has(stop.id)) return "pickupOnly";
            if (filteredIds.has(stop.id)) return "filtered";
            return insideIds.has(stop.id) ? "offRoute" : "outside";
        },
        [stateOf, stopById, filteredIds, insideIds],
    );
    const exclude = useCallback(
        (ids: string[], excluded: boolean) =>
            dispatch({ type: "stops", ids, excluded }),
        [],
    );
    const inspection = useInspection({
        feedVersion: catalog.feedVersion,
        date: state.lastValidDate,
        catalog,
        stopById,
        routeById: catalog.routeById,
        stateOf,
        scope: editor ? "border" : suggesting ? "suggest" : tab,
    });
    const { stop: inspected, line } = inspection;

    function inspect(stop: TransitStop, zoomIn?: boolean) {
        inspection.inspect(stop);
        setExpanded(false);
        focusOn({ ...stop, onlyIfOffscreen: !zoomIn });
    }

    function focusControl(id: string) {
        inspection.close();
        requestAnimationFrame(() => document.getElementById(id)?.focus());
    }

    function startBorder(mode: EditorMode) {
        setExpanded(false);
        setEditor(startEditor(mode, draft.border));
    }

    const editingMode = editor?.mode;
    const endBorder = useCallback(() => {
        setEditor(null);
        requestAnimationFrame(() =>
            document.getElementById(`setup-${editingMode}`)?.focus(),
        );
    }, [editingMode]);

    function finishBorder() {
        if (!editor) return;
        const result = finishEdit(editor);
        if (typeof result === "string") {
            setEditor({ ...editor, note: result });
            return;
        }
        dispatch({ type: "boundary", border: result });
        endBorder();
    }

    const editing = editor !== null;
    useEffect(() => {
        if (!editing) return;
        const onKey = (event: globalThis.KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                endBorder();
            } else if (event.key === "z" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                editBorder({ type: "undo" });
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [editing, editBorder, endBorder]);

    function firstDayProblem(): string | undefined {
        return problems.find(
            ({ fieldId, day = 1 }) => fieldId !== NAME_FIELD && day === 1,
        )?.fieldId;
    }

    function openSuggest() {
        const field = firstDayProblem();
        if (field) return showField(field);
        setForm(openForm(game));
        setTab("stops");
        setSuggesting({ status: "idle" });
    }

    function closeSuggest() {
        setSuggesting(null);
        focusControl("setup-suggest");
    }

    function undoSuggest() {
        dispatch({ type: "undoSuggestion" });
        focusControl("setup-suggest");
    }

    function editForm(next: SuggestForm) {
        setForm(next);
        setSuggesting({ status: "idle" });
    }

    function runSuggest(run: SuggestRun) {
        inspection.close();
        setSuggesting(run);
        if (run.status !== "ready") return;
        setExpanded(false);
        focusOn({ wholeBorder: true });
    }

    function chooseStart(stop: TransitStop) {
        if (suggesting) editForm({ ...form, start: "fixed", startId: stop.id });
        else dispatch({ type: "start", id: stop.id });
        focusControl(suggesting ? "suggest-start" : `setup-tab-${tab}`);
        focusOn({ ...stop, onlyIfOffscreen: true });
    }

    function clearStart() {
        dispatch({ type: "start", id: null });
    }

    function findStart() {
        setTab("stops");
        focusControl("setup-stop-search");
    }

    function showField(id: string) {
        setTab("game");
        setExpanded(true);
        focusControl(id);
        requestAnimationFrame(() =>
            document.getElementById(id)?.closest(".field")?.scrollIntoView(),
        );
    }

    function showRoutes() {
        setTab("routes");
        inspection.close();
    }

    function checkService(from: string) {
        const field = firstDayProblem();
        if (field) return showField(field);
        if (!preview.stops.length) return showRoutes();
        setServiceFrom(from);
    }

    function closeService() {
        requestAnimationFrame(() =>
            document.getElementById(serviceFrom ?? "")?.focus(),
        );
        setServiceFrom(null);
    }

    function reviewDays() {
        const suggestion = usedSuggestion(game)?.settings;
        dispatch({ type: "sortDays" });
        setReview({
            catalog,
            template: sharedTemplate(catalog, game),
            days: days.flatMap((day) => validDay(day) ?? []),
            ...(suggestion && {
                suggestion,
                firstStopIds: preview.stops.map(({ id }) => id),
            }),
        });
    }

    function leaveReview() {
        setReview(null);
        setTab("game");
        requestAnimationFrame(() =>
            document.getElementById("setup-days")?.scrollIntoView(),
        );
    }

    function send({ template, days }: Approval) {
        const suggestion = usedSuggestion(game)?.settings;
        const plan = { days, ...(suggestion && { suggestion }) };
        const checked = createPlan(catalog, template, plan);
        if (!checked.ok) return setRefused(issueText(checked.issues));
        // The confirmation returns focus here. A closed review leaves it nowhere,
        // and Safari doesn't focus a tapped button.
        createButton.current?.focus({ preventScroll: true });
        onCreate(template, { publicName: game.name.trim(), plan });
    }

    function approve(approved: DayInput[]) {
        if (!review) return;
        const approval = { template: review.template, days: approved };
        dispatch({ type: "approve", approval });
        setReview(null);
        afterReviewLeavesHistory(() => send(approval));
    }

    function create() {
        if (creating) return;
        setRefused(null);
        if (problem) return showField(problem.fieldId);
        if (!setup || !firstDay) {
            if (startBlocks) return showField("setup-start");
            return showRoutes();
        }
        if (outdated || tooMany) {
            setTab("stops");
            focusControl("setup-suggest");
            return;
        }
        if (game.approval) return send(game.approval);
        if (days.length > 1) return reviewDays();
        send({
            template: sharedTemplate(catalog, game),
            days: [
                {
                    ...firstDay,
                    ...(usedSuggestion(game) && {
                        stopIds: preview.stops.map(({ id }) => id),
                    }),
                },
            ],
        });
    }

    function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
        const index = TABS.findIndex((item) => item.id === tab);
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = TABS[(index + step + TABS.length) % TABS.length].id;
        setTab(next);
        document.getElementById(`setup-tab-${next}`)?.focus();
    }

    const fitNote = (() => {
        if (!fit) return { tone: "danger", text: "No stops in the game yet" };
        if (fit.stops !== "within")
            return {
                tone: "warning",
                text: `${fit.stops === "above" ? "More" : "Fewer"} stops than the ${sizeLabel} guide`,
            };
        if (fit.area !== "within")
            return {
                tone: "warning",
                text: `${fit.area === "above" ? "Larger" : "Smaller"} area than the ${sizeLabel} guide`,
            };
        return { tone: "success", text: `Within the ${sizeLabel} guide` };
    })();

    const total = formatCount(fit?.counts.total ?? 0);
    const unit = fit?.counts.total === 1 ? "stop" : "stops";
    const area = formatArea(fit?.areaSqMi ?? 0);
    const summary = (
        <div className="summary" aria-live="polite">
            <p className="summary__count num">
                <strong>{total}</strong> {unit} · <strong>{area}</strong> sq mi
            </p>
            <p className="summary__detail num">
                {formatCount(fit?.counts.rail ?? 0)} rail ·{" "}
                {formatCount(fit?.counts.bus ?? 0)} bus ·{" "}
                <span className={`is-${fitNote.tone}`}>{fitNote.text}</span>
            </p>
        </div>
    );
    const panelToggle = (
        <button
            type="button"
            className="icon-button panel-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? "Show more map" : "Show more settings"}
            onClick={() => setExpanded(!expanded)}
        >
            {expanded ? (
                <ChevronDown aria-hidden size={20} />
            ) : (
                <ChevronUp aria-hidden size={20} />
            )}
        </button>
    );

    const editStats = editedRing
        ? `${total} ${unit} · ${area} sq mi`
        : edited?.problem === "crossing"
          ? "Border crosses itself"
          : edited?.problem === "tooMany"
            ? "Too many road bends"
            : "Add at least 3 points";

    const stopCard = inspected ? (
        <SetupStopCard
            stop={inspected}
            inspection={inspection}
            routeById={catalog.routeById}
            status={statusOf(inspected)}
            start={
                inspected.id !== mapStart?.id
                    ? undefined
                    : mapStart.trial
                      ? "trial"
                      : "game"
            }
            onPick={inspect}
            onExclude={suggesting ? undefined : exclude}
            onStart={() => chooseStart(inspected)}
            onClearStart={suggesting ? undefined : clearStart}
        />
    ) : null;

    const serviceDayShown =
        firstDay && (suggesting ? trialDay(firstDay, form) : firstDay);
    const dayService = (day: PlayDay, board: Board, onClose: () => void) => (
        <ServicePanel
            catalog={catalog}
            day={day}
            boundary={board.setup.boundary}
            stops={board.stops}
            start={board.startStop}
            hidingMinutes={board.setup.hidingMinutes}
            onClose={onClose}
        />
    );

    const mapClick = !editor
        ? inspection.close
        : editor.mode === "draw"
          ? (point: LatLng) =>
                editBorder({ type: "append", at: [point.lng, point.lat] })
          : undefined;

    const hidingMinutes = parseMinutes(draft.hidingMinutes);
    const gameSummary = (
        <>
            {problems.some(({ fieldId }) => fieldId === "setup-date")
                ? "Check game date"
                : gameDate.format(new Date(draft.date + "T12:00Z"))}
            {days.length > 1 &&
                ` + ${days.length - 1} more ${days.length === 2 ? "day" : "days"}`}
            {hidingMinutes !== null && ` · ${hidingMinutes} min to hide`}
        </>
    );

    return (
        <>
            <div
                className="setup"
                data-editing={editor ? "" : undefined}
                data-expanded={expanded ? "" : undefined}
                data-inspecting={inspected ? "" : undefined}
                inert={serviceFrom !== null}
            >
                <header className="setup-top">
                    <div className="setup-title">
                        {onGames ? (
                            <button
                                type="button"
                                className="secondary games-back"
                                onClick={onGames}
                            >
                                <ChevronLeft aria-hidden size={20} />
                                <span className="sr-only">Games</span>
                            </button>
                        ) : (
                            <img
                                src="/live/icon.svg"
                                alt=""
                                width="40"
                                height="40"
                            />
                        )}
                        <div>
                            <h1>Denver Hide &amp; Seek</h1>
                            {editor || suggesting ? (
                                <p className="num">{gameSummary}</p>
                            ) : (
                                <button
                                    type="button"
                                    className="setup-when num"
                                    onClick={() => showField(NAME_DAYS)}
                                >
                                    <span>
                                        {gameSummary}
                                        <Pencil aria-hidden size={12} />
                                    </span>
                                    <span className="sr-only">
                                        Edit name and days
                                    </span>
                                </button>
                            )}
                        </div>
                    </div>
                    <button
                        type="button"
                        className="secondary"
                        onClick={onJoin}
                    >
                        <span>
                            Join<span className="join-more"> game</span>
                        </span>
                    </button>
                </header>
                <main className="setup-body">
                    <div className="setup-map">
                        <GameMap
                            boundary={draft.border.ring}
                            stops={day.stops}
                            possibleIds={possibleIds}
                            excludedIds={excludedIds}
                            selectedId={inspected?.id}
                            radiusMiles={radius}
                            onStop={inspect}
                            onPoint={mapClick}
                            line={line}
                            onCloseLine={inspection.dismiss}
                            focusRequest={focusRequest}
                            editingBorder={editing}
                            start={mapStart}
                            preview={previewing}
                        >
                            {editor ? (
                                <BorderHandles
                                    editor={editor}
                                    dispatch={editBorder}
                                    onFinish={finishBorder}
                                    mapRef={mapRef}
                                />
                            ) : null}
                        </GameMap>
                        <p className="sr-only" role="status">
                            {gameStart
                                ? `${gameStart.name} is the start for both teams.`
                                : null}
                        </p>
                        {editor || previewing || line ? null : <Legend />}
                    </div>
                    <aside className="setup-panel" aria-label="Game setup">
                        {editor ? (
                            <BorderBar
                                editor={editor}
                                dispatch={editBorder}
                                stats={editStats}
                                snapTo={snapTo}
                                roads={roadsLoad}
                                onSnapTo={setSnapTo}
                                onAddCenter={() => {
                                    const center = mapRef.current?.getCenter();
                                    if (center)
                                        editBorder({
                                            type: "append",
                                            at: [center.lng, center.lat],
                                        });
                                }}
                                onReset={() =>
                                    editBorder({
                                        type: "reset",
                                        ring: starterSetup(
                                            catalog,
                                            draft.size,
                                            state.lastValidDate,
                                        ).boundary,
                                    })
                                }
                                onCancel={endBorder}
                                onFinish={finishBorder}
                            />
                        ) : suggesting && firstDay ? (
                            <SuggestPanel
                                catalog={catalog}
                                state={state}
                                day={firstDay}
                                covered={serviceFrom !== null}
                                stops={day.stops}
                                form={form}
                                run={suggesting}
                                summary={summary}
                                toggle={panelToggle}
                                stopCard={stopCard}
                                onForm={editForm}
                                onField={focusControl}
                                onRun={runSuggest}
                                onApply={(suggest: SuggestAction) => {
                                    dispatch({
                                        type: "useSuggestion",
                                        suggest,
                                        settings: {
                                            limit: Number(form.limit),
                                            chosenRoutesOnly:
                                                form.chosenRoutesOnly,
                                            start: form.start,
                                        },
                                        start:
                                            form.start === "fixed"
                                                ? form.time
                                                : start,
                                    });
                                    closeSuggest();
                                }}
                                onService={() =>
                                    checkService("suggest-service")
                                }
                                onCancel={closeSuggest}
                            />
                        ) : (
                            <>
                                <div className="panel-head">
                                    {summary}
                                    {panelToggle}
                                    <div
                                        className="tabs"
                                        role="tablist"
                                        aria-label="Setup sections"
                                    >
                                        {TABS.map((item) => (
                                            <button
                                                key={item.id}
                                                id={`setup-tab-${item.id}`}
                                                type="button"
                                                role="tab"
                                                className="tab"
                                                aria-selected={tab === item.id}
                                                aria-controls="setup-tabpanel"
                                                tabIndex={
                                                    tab === item.id ? 0 : -1
                                                }
                                                onClick={() => {
                                                    setTab(item.id);
                                                    inspection.close();
                                                }}
                                                onKeyDown={onTabKey}
                                            >
                                                {item.label}
                                                {item.id === "routes" ? (
                                                    <span className="tab__count num">
                                                        {draft.routeIds.size -
                                                            inactiveIds.size}
                                                    </span>
                                                ) : item.id === "stops" &&
                                                  draft.excludedStopIds.size >
                                                      0 ? (
                                                    <span className="tab__count num">
                                                        −
                                                        {
                                                            draft
                                                                .excludedStopIds
                                                                .size
                                                        }
                                                    </span>
                                                ) : null}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                {stopCard}
                                <div
                                    key={tab}
                                    className="panel-scroll"
                                    id="setup-tabpanel"
                                    role="tabpanel"
                                    aria-labelledby={`setup-tab-${tab}`}
                                >
                                    {tab === "game" ? (
                                        <GameTab
                                            catalog={catalog}
                                            game={game}
                                            problems={problems}
                                            fit={fit}
                                            dispatch={dispatch}
                                            onSuggest={openSuggest}
                                            onService={() =>
                                                checkService("setup-service")
                                            }
                                            onReviewAgain={reviewDays}
                                        >
                                            <StartField
                                                stop={gameStart}
                                                detail={
                                                    gameStart &&
                                                    describe(
                                                        gameStart,
                                                        catalog.routeById,
                                                    )
                                                }
                                                problem={
                                                    gameStart &&
                                                    !stopById.has(gameStart.id)
                                                        ? `No RTD service here on ${formatDate(state.lastValidDate, true)}. Choose another start or clear it.`
                                                        : undefined
                                                }
                                                onFind={findStart}
                                                onShow={() => {
                                                    if (!gameStart) return;
                                                    focusOn(gameStart);
                                                    setExpanded(false);
                                                }}
                                                onClear={() => {
                                                    clearStart();
                                                    focusControl("setup-start");
                                                }}
                                            />
                                        </GameTab>
                                    ) : tab === "border" ? (
                                        <BorderTab
                                            draft={draft}
                                            fit={fit}
                                            edgeCount={edgeStops.length}
                                            onReviewEdge={() => {
                                                setTab("stops");
                                                setExpanded(true);
                                                requestAnimationFrame(() =>
                                                    document
                                                        .getElementById(
                                                            "edge-title",
                                                        )
                                                        ?.focus({
                                                            preventScroll: true,
                                                        }),
                                                );
                                            }}
                                            onBorder={startBorder}
                                        />
                                    ) : tab === "routes" ? (
                                        <RoutePicker
                                            routes={pickerRoutes}
                                            chosen={draft.routeIds}
                                            counts={routeCounts}
                                            inactive={inactiveIds}
                                            onToggle={(ids, on) =>
                                                dispatch({
                                                    type: "routes",
                                                    ids,
                                                    on,
                                                })
                                            }
                                            onNone={() =>
                                                dispatch({ type: "noRoutes" })
                                            }
                                        >
                                            {fit?.stops === "above" ? (
                                                <div className="notice">
                                                    <p>
                                                        That&apos;s more stops
                                                        than the {sizeLabel}{" "}
                                                        guide.
                                                    </p>
                                                    <button
                                                        type="button"
                                                        className="secondary compact"
                                                        onClick={openSuggest}
                                                    >
                                                        Suggest stops
                                                    </button>
                                                </div>
                                            ) : null}
                                        </RoutePicker>
                                    ) : (
                                        <StopPicker
                                            inside={inside}
                                            outside={outside}
                                            edge={edgeStops}
                                            excluded={excludedStops}
                                            statusOf={statusOf}
                                            routeById={catalog.routeById}
                                            suggested={draft.suggested !== null}
                                            onExclude={exclude}
                                            onShow={(stop) =>
                                                inspect(
                                                    stop,
                                                    stop.routeIds.length > 1,
                                                )
                                            }
                                        >
                                            <SuggestStatus
                                                game={game}
                                                onSuggest={openSuggest}
                                                onUndo={undoSuggest}
                                            />
                                        </StopPicker>
                                    )}
                                </div>
                                <footer className="panel-foot">
                                    {error || refused ? (
                                        <p
                                            className="foot-message is-error"
                                            role="alert"
                                        >
                                            {refused ?? error}
                                        </p>
                                    ) : blocking ? (
                                        <p
                                            className="foot-message"
                                            id="setup-blocking"
                                        >
                                            {blocking}
                                            {startBlocks ? (
                                                <>
                                                    {" "}
                                                    <button
                                                        type="button"
                                                        className="foot-link"
                                                        onClick={() =>
                                                            showField(
                                                                "setup-start",
                                                            )
                                                        }
                                                    >
                                                        Fix
                                                        <span className="sr-only">
                                                            {" "}
                                                            the start
                                                        </span>
                                                    </button>
                                                </>
                                            ) : null}
                                        </p>
                                    ) : outdated && tab === "stops" ? (
                                        <p
                                            className="foot-message"
                                            id="setup-blocking"
                                        >
                                            Suggest again or undo to create this
                                            game.
                                        </p>
                                    ) : outdated ? (
                                        <p
                                            className="foot-message"
                                            id="setup-blocking"
                                            role="status"
                                        >
                                            Suggested stops are out of date.{" "}
                                            <button
                                                type="button"
                                                className="foot-link"
                                                onClick={() => {
                                                    setTab("stops");
                                                    focusControl(
                                                        "setup-suggest",
                                                    );
                                                }}
                                            >
                                                Review
                                            </button>
                                        </p>
                                    ) : null}
                                    <button
                                        ref={createButton}
                                        type="button"
                                        className="primary"
                                        disabled={creating}
                                        data-blocked={blocked ? "" : undefined}
                                        aria-describedby={
                                            blocked && !error
                                                ? "setup-blocking"
                                                : undefined
                                        }
                                        onClick={create}
                                    >
                                        {creating ? (
                                            <>
                                                <LoaderCircle
                                                    aria-hidden
                                                    size={18}
                                                    className="spin"
                                                />
                                                Creating game…
                                            </>
                                        ) : (
                                            "Create game"
                                        )}
                                    </button>
                                </footer>
                            </>
                        )}
                    </aside>
                </main>
            </div>
            {serviceFrom && serviceDayShown ? (
                <ServicePanel
                    catalog={catalog}
                    day={serviceDayShown}
                    boundary={draft.border.ring}
                    stops={preview.stops}
                    start={preview.startStop}
                    hidingMinutes={hidingMinutes ?? 0}
                    onClose={closeService}
                />
            ) : null}
            {review ? (
                <DayReview
                    {...review}
                    purpose="create"
                    onBack={leaveReview}
                    onApprove={approve}
                    renderService={dayService}
                />
            ) : null}
        </>
    );
}
