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
import { GameMap, type LatLng } from "@/live/GameMap";
import { borderStops } from "@/live/geography";
import {
    closeRing,
    type Editor,
    type EditorAction,
    type EditorMode,
    editorReducer,
    finishRing,
    isClosable,
    startEditor,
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
    initialSetup,
    parseRadius,
    previewSetup,
    reduceSetup,
    type SetupAction,
    type SetupState,
    SIZE_LABEL,
    stopsInside,
} from "@/live/setup/draft";
import { GameTab } from "@/live/setup/GameTab";
import { RoutePicker } from "@/live/setup/RoutePicker";
import {
    StopCard,
    StopGlyph,
    StopPicker,
    type StopStatus,
} from "@/live/setup/StopPicker";
import { type Catalog, serviceDay, type TransitStop } from "@/live/transit";

export interface SetupScreenProps {
    catalog: Catalog;
    onCreate: (setup: Setup) => void;
    onJoin: () => void;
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
                <svg
                    className="stop-glyph"
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                >
                    <circle cx="6" cy="6" r="4.5" className="is-excluded" />
                    <path d="M3.5 8.5l5-5" className="is-excluded" />
                </svg>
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
    const { draft } = state;
    const [tab, setTab] = useState<Tab>("game");
    const [expanded, setExpanded] = useState(false);
    const [selectedId, setSelectedId] = useState<string>();
    const [focus, setFocus] = useState<LatLng>();
    const [editor, setEditor] = useState<Editor | null>(null);
    const editBorder = useCallback(
        (action: EditorAction) =>
            setEditor((current) => current && editorReducer(current, action)),
        [],
    );
    const mapRef = useRef<L.Map | null>(null);

    const day = useMemo(
        () => serviceDay(catalog, state.serviceDate),
        [catalog, state.serviceDate],
    );
    const liveCorners = useDeferredValue(editor?.corners);
    const editedRing = useMemo(
        () =>
            liveCorners && isClosable(liveCorners)
                ? closeRing(liveCorners)
                : null,
        [liveCorners],
    );
    const ring = editedRing ?? draft.boundary;
    const preview = useMemo(
        () => previewBoard(catalog, previewSetup(catalog, state, ring)),
        [catalog, state, ring],
    );
    const inside = useMemo(() => stopsInside(day.stops, ring), [day, ring]);
    const insideIds = useMemo(
        () => new Set(inside.map((stop) => stop.id)),
        [inside],
    );
    const routeCounts = useMemo(() => countByRoute(inside), [inside]);
    const possibleIds = useMemo(
        () => new Set(preview.stops.map((stop) => stop.id)),
        [preview],
    );
    const excludedIds = useMemo(
        () => new Set(preview.excludedStops.map((stop) => stop.id)),
        [preview],
    );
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

    const errors = fieldErrors(catalog, draft);
    const setup = finalSetup(catalog, state, preview);
    const blocking = Object.values(errors)[0] ?? issueText(preview.issues);
    const fit = preview.fit;
    const sizeLabel = SIZE_LABEL[draft.size];
    const radius = parseRadius(draft.radiusMiles) ?? undefined;
    const edgeStops = useMemo(
        () => (radius ? borderStops(preview.stops, ring, radius) : []),
        [preview.stops, ring, radius],
    );

    const statusOf = useCallback(
        (stop: TransitStop): StopStatus => {
            if (possibleIds.has(stop.id)) return "in";
            if (draft.excludedStopIds.has(stop.id)) return "excluded";
            return insideIds.has(stop.id) ? "offRoute" : "outside";
        },
        [possibleIds, insideIds, draft.excludedStopIds],
    );
    const exclude = useCallback(
        (ids: string[], excluded: boolean) =>
            dispatch({ type: "stops", ids, excluded }),
        [],
    );
    const selected = selectedId ? stopById.get(selectedId) : undefined;

    function startBorder(mode: EditorMode) {
        setSelectedId(undefined);
        setExpanded(false);
        setEditor(startEditor(mode, draft.boundary));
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
        const result = finishRing(editor);
        if (!Array.isArray(result)) {
            setEditor({ ...editor, note: result });
            return;
        }
        dispatch({ type: "boundary", ring: result });
        endBorder();
    }

    const editing = editor !== null;
    useEffect(() => {
        if (!editing) return;
        const onKey = (event: globalThis.KeyboardEvent) => {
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

    function showField(field: Field) {
        setTab("game");
        requestAnimationFrame(() =>
            document.getElementById(`setup-${field}`)?.focus(),
        );
    }

    function create() {
        if (creating) return;
        const field = (Object.keys(errors) as Field[])[0];
        if (field) return showField(field);
        if (!setup) {
            setTab("routes");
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

    const editStats = editedRing
        ? `${formatCount(preview.fit?.counts.total ?? 0)} stops · ${formatArea(preview.fit?.areaSqMi ?? 0)} sq mi`
        : "Add at least 3 points";

    const mapClick = !editor
        ? () => setSelectedId(undefined)
        : editor.mode === "draw"
          ? (point: LatLng) =>
                editBorder({ type: "append", at: [point.lng, point.lat] })
          : undefined;

    return (
        <div
            className="setup"
            data-editing={editor ? "" : undefined}
            data-expanded={expanded ? "" : undefined}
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
                        boundary={draft.boundary}
                        stops={day.stops}
                        possibleIds={possibleIds}
                        excludedIds={excludedIds}
                        selectedId={editor ? undefined : selectedId}
                        radiusMiles={radius}
                        onStop={(stop) => setSelectedId(stop.id)}
                        onPoint={mapClick}
                        focus={focus}
                        editing={editing}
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
                    {editor ? null : <Legend />}
                    {selected && !editor ? (
                        <StopCard
                            stop={selected}
                            status={statusOf(selected)}
                            routeById={catalog.routeById}
                            onExclude={exclude}
                            onClose={() => setSelectedId(undefined)}
                        />
                    ) : null}
                </div>
                <aside className="setup-panel" aria-label="Game setup">
                    {editor ? (
                        <BorderBar
                            editor={editor}
                            dispatch={editBorder}
                            stats={editStats}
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
                                        state.serviceDate,
                                    ).boundary,
                                })
                            }
                            onCancel={endBorder}
                            onFinish={finishBorder}
                        />
                    ) : (
                        <>
                            <div className="panel-head">
                                <div className="summary" aria-live="polite">
                                    <p className="summary__count num">
                                        <strong>
                                            {formatCount(
                                                fit?.counts.total ?? 0,
                                            )}
                                        </strong>{" "}
                                        stops ·{" "}
                                        <strong>
                                            {formatArea(fit?.areaSqMi ?? 0)}
                                        </strong>{" "}
                                        sq mi
                                    </p>
                                    <p className="summary__detail num">
                                        {formatCount(fit?.counts.rail ?? 0)}{" "}
                                        rail ·{" "}
                                        {formatCount(fit?.counts.bus ?? 0)} bus
                                        ·{" "}
                                        <span className={`is-${fitNote.tone}`}>
                                            {fitNote.text}
                                        </span>
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    className="icon-button panel-toggle"
                                    aria-expanded={expanded}
                                    aria-label={
                                        expanded
                                            ? "Show more map"
                                            : "Show more settings"
                                    }
                                    onClick={() => setExpanded(!expanded)}
                                >
                                    {expanded ? (
                                        <ChevronDown aria-hidden size={20} />
                                    ) : (
                                        <ChevronUp aria-hidden size={20} />
                                    )}
                                </button>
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
                                            onClick={() => setTab(item.id)}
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
                                    />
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
                                    />
                                ) : (
                                    <StopPicker
                                        inside={inside}
                                        edge={edgeStops}
                                        excluded={excludedStops}
                                        statusOf={statusOf}
                                        routeById={catalog.routeById}
                                        onExclude={exclude}
                                        onShow={(stop) => {
                                            setSelectedId(stop.id);
                                            setFocus({
                                                lat: stop.lat,
                                                lng: stop.lng,
                                            });
                                            setExpanded(false);
                                        }}
                                    />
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
