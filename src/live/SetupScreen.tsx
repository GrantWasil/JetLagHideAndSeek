import "./setup.css";

import type * as L from "leaflet";
import { ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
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
    type Issue,
    previewBoard,
    type Setup,
    starterSetup,
} from "@/live/board";
import { GameMap, type LatLng, useMapFocus } from "@/live/GameMap";
import { borderStops } from "@/live/geography";
import { type StopState, useInspection } from "@/live/inspection";
import type { PlanInput } from "@/live/plan";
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
import {
    countByRoute,
    denverToday,
    type Field,
    fieldErrors,
    finalSetup,
    formatArea,
    formatCount,
    formatDate,
    initialSetup,
    parseRadius,
    previewSetup,
    reduceSetup,
    type SetupAction,
    type SetupState,
    SIZE_LABEL,
    stopsInside,
    type SuggestAction,
    suggestionChanges,
} from "@/live/setup/draft";
import { GameTab } from "@/live/setup/GameTab";
import { RoutePicker } from "@/live/setup/RoutePicker";
import { StartField } from "@/live/setup/StartField";
import {
    describe,
    SetupStopCard,
    StopPicker,
    type StopStatus,
} from "@/live/setup/StopPicker";
import {
    reopenForm,
    type SuggestForm,
    suggestForm,
} from "@/live/setup/suggest-request";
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
    creating,
    error,
}: SetupScreenProps) {
    const [state, dispatch] = useReducer(
        (current: SetupState, action: SetupAction) =>
            reduceSetup(catalog, current, action),
        catalog,
        (source) => initialSetup(source, denverToday(source.timezone)),
    );
    const [form, setForm] = useState(() => suggestForm(state.draft.size));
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

    const errors = fieldErrors(catalog, draft);
    const setup = finalSetup(catalog, shown, preview);
    const outdated = suggestionChanges(state).length > 0;
    const fieldError = Object.values(errors)[0];
    const blocking = fieldError ?? issueText(preview.issues);
    const startBlocks =
        !fieldError && preview.issues[0]?.path === "startStopId";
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

    function openSuggest() {
        const field = (Object.keys(errors) as Field[])[0];
        if (field) return showField(field);
        setForm(reopenForm(form, state));
        setTab("stops");
        setSuggesting({ status: "idle" });
    }

    function closeSuggest() {
        setSuggesting(null);
        focusControl("setup-suggest");
    }

    function undoSuggest() {
        dispatch({ type: "undoSuggestion" });
        setForm({ ...form, chosenRoutesOnly: false });
        focusControl("setup-suggest");
    }

    function editForm(next: SuggestForm) {
        setForm(next);
        setSuggesting({ status: "idle" });
    }

    function runSuggest(run: SuggestRun) {
        inspection.close();
        setSuggesting(run);
        if (run.status === "ready") setExpanded(false);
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

    function showField(field: Field | "start") {
        setTab("game");
        focusControl(`setup-${field}`);
    }

    function create() {
        if (creating) return;
        const field = (Object.keys(errors) as Field[])[0];
        if (field) return showField(field);
        if (!setup) {
            if (startBlocks) return showField("start");
            setTab("routes");
            inspection.close();
            return;
        }
        onCreate(setup);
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

    const mapClick = !editor
        ? inspection.close
        : editor.mode === "draw"
          ? (point: LatLng) =>
                editBorder({ type: "append", at: [point.lng, point.lat] })
          : undefined;

    return (
        <div
            className="setup"
            data-editing={editor ? "" : undefined}
            data-expanded={expanded ? "" : undefined}
            data-inspecting={inspected ? "" : undefined}
        >
            <header className="setup-top">
                <div className="setup-title">
                    <img src="/live/icon.svg" alt="" width="40" height="40" />
                    <div>
                        <h1>Denver Hide &amp; Seek</h1>
                        <p className="num">
                            {errors.date
                                ? "Check game date"
                                : gameDate.format(
                                      new Date(draft.date + "T12:00Z"),
                                  )}
                            {!errors.hidingMinutes &&
                                ` · ${Number(draft.hidingMinutes)} min to hide`}
                        </p>
                    </div>
                </div>
                <button type="button" className="secondary" onClick={onJoin}>
                    Join game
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
                    ) : suggesting ? (
                        <SuggestPanel
                            catalog={catalog}
                            state={state}
                            stops={day.stops}
                            form={form}
                            run={suggesting}
                            summary={summary}
                            toggle={panelToggle}
                            stopCard={stopCard}
                            onForm={editForm}
                            onField={focusControl}
                            onRun={runSuggest}
                            onApply={(action: SuggestAction) => {
                                dispatch(action);
                                closeSuggest();
                            }}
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
                                            tabIndex={tab === item.id ? 0 : -1}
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
                                              draft.excludedStopIds.size > 0 ? (
                                                <span className="tab__count num">
                                                    −
                                                    {draft.excludedStopIds.size}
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
                                        state={state}
                                        errors={errors}
                                        fit={fit}
                                        dispatch={dispatch}
                                        onSuggest={openSuggest}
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
                                                showField("start");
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
                                                    That&apos;s more stops than
                                                    the {sizeLabel} guide.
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
                                            state={state}
                                            onSuggest={openSuggest}
                                            onUndo={undoSuggest}
                                        />
                                    </StopPicker>
                                )}
                            </div>
                            <footer className="panel-foot">
                                {error ? (
                                    <p
                                        className="foot-message is-error"
                                        role="alert"
                                    >
                                        {error}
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
                                                        showField("start")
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
                                ) : outdated && tab !== "stops" ? (
                                    <p className="foot-message" role="status">
                                        Suggested stops are out of date.{" "}
                                        <button
                                            type="button"
                                            className="foot-link"
                                            onClick={() => {
                                                setTab("stops");
                                                focusControl("setup-suggest");
                                            }}
                                        >
                                            Review
                                        </button>
                                    </p>
                                ) : null}
                                <button
                                    type="button"
                                    className="primary"
                                    disabled={creating}
                                    data-blocked={blocking ? "" : undefined}
                                    aria-describedby={
                                        blocking ? "setup-blocking" : undefined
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
    );
}
