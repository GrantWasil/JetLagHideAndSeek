import * as L from "leaflet";
import { Check, Crosshair, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
    CircleMarker,
    Marker,
    Polygon,
    Polyline,
    useMap,
    useMapEvents,
} from "react-leaflet";

import type { Point } from "@/live/board";
import {
    type Corners,
    type Editor,
    type EditorAction,
    type Note,
    traceBorder,
} from "@/live/setup/border";
import { middleOf, sharedRoad } from "@/live/setup/corner";
import { sentenceList } from "@/live/setup/GameTab";
import type { RoadsLoad, SnapMode } from "@/live/setup/use-roads";

const INK = "#1f2f3f";
const PRIMARY = "#1d5fd6";
const DANGER = "#c62828";

type Dispatch = (action: EditorAction) => void;

const toLatLng = ([lng, lat]: Point): L.LatLngTuple => [lat, lng];

const icons = new Map<string, L.DivIcon>();

/** Icons stay the same object while a point is dragged: replacing one cancels Leaflet's drag. */
function cornerIcon(index: number, count: number, first: boolean): L.DivIcon {
    const key = `${index}/${count}/${first}`;
    let icon = icons.get(key);
    if (!icon) {
        icon = L.divIcon({
            className: `border-corner${first ? " is-first" : ""}`,
            iconSize: [40, 40],
            html: `<span class="border-corner__dot" data-corner="${index}"></span><span class="sr-only">Border point ${index + 1} of ${count}</span>`,
        });
        icons.set(key, icon);
    }
    return icon;
}

const midIcon = L.divIcon({
    className: "border-mid",
    iconSize: [36, 36],
    html: '<span class="border-mid__dot"></span><span class="sr-only">Add a point here</span>',
});

function CornerHandle({
    index,
    at,
    count,
    draw,
    dispatch,
    finish,
}: {
    index: number;
    at: Point;
    count: number;
    draw: boolean;
    dispatch: Dispatch;
    finish: RefObject<() => void>;
}) {
    const handlers = useMemo<L.LeafletEventHandlerFnMap>(
        () => ({
            click: () => {
                if (draw && index === 0 && count >= 3) finish.current();
                else if (!draw) dispatch({ type: "select", index });
            },
            dragstart: () => dispatch({ type: "select", index }),
            drag: (event) => {
                const at = (event.target as L.Marker).getLatLng();
                dispatch({ type: "drag", index, to: [at.lng, at.lat] });
            },
            dragend: () => dispatch({ type: "drop" }),
        }),
        [index, count, draw, dispatch, finish],
    );
    return (
        <Marker
            position={toLatLng(at)}
            icon={cornerIcon(index, count, draw && index === 0)}
            draggable={!draw}
            autoPan
            eventHandlers={handlers}
        />
    );
}

export function BorderHandles({
    editor,
    dispatch,
    onFinish,
    mapRef,
}: {
    editor: Editor;
    dispatch: Dispatch;
    onFinish: () => void;
    mapRef: RefObject<L.Map | null>;
}) {
    const map = useMap();
    const [zoom, setZoom] = useState(() => map.getZoom());
    useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
    const finish = useRef(onFinish);
    finish.current = onFinish;
    const current = useRef(editor);
    current.current = editor;

    useEffect(() => {
        mapRef.current = map;
        map.doubleClickZoom.disable();
        return () => {
            mapRef.current = null;
            map.doubleClickZoom.enable();
        };
    }, [map, mapRef]);

    useEffect(() => {
        const container = map.getContainer();
        const onKey = (event: KeyboardEvent) => {
            const dot = (event.target as HTMLElement).querySelector?.(
                "[data-corner]",
            );
            if (!dot || current.current.mode !== "edit") return;
            const index = Number(dot.getAttribute("data-corner"));
            const step = event.shiftKey ? 40 : 8;
            const delta = {
                ArrowLeft: [-step, 0],
                ArrowRight: [step, 0],
                ArrowUp: [0, -step],
                ArrowDown: [0, step],
            }[event.key];
            if (delta) {
                const [lng, lat] = current.current.corners[index].at;
                const to = map.containerPointToLatLng(
                    map
                        .latLngToContainerPoint([lat, lng])
                        .add(delta as L.PointTuple),
                );
                dispatch({ type: "move", index, to: [to.lng, to.lat] });
            } else if (event.key === "Delete" || event.key === "Backspace") {
                dispatch({ type: "remove", index });
            } else {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
        };
        container.addEventListener("keydown", onKey);
        return () => container.removeEventListener("keydown", onKey);
    }, [map, dispatch]);

    const { corners, mode, selected } = editor;
    const draw = mode === "draw";
    const { legs, problem } = traceBorder(corners);
    const lines = legs.map((leg) => leg.map(toLatLng));
    const closing = lines[lines.length - 1];
    const color = problem === null || corners.length < 3 ? INK : DANGER;
    const mids = draw
        ? []
        : corners.flatMap((corner, i) => {
              const line = lines[i].map((at) => map.project(at, zoom));
              const length = line
                  .slice(1)
                  .reduce((sum, at, k) => sum + line[k].distanceTo(at), 0);
              if (length < 64) return [];
              const next = corners[(i + 1) % corners.length];
              return [{ i, at: middleOf(corner, next).at }];
          });
    const chosen = selected === null ? undefined : corners[selected];

    return (
        <>
            {draw ? (
                <>
                    <Polyline
                        positions={lines.slice(0, -1)}
                        pathOptions={{
                            color: INK,
                            weight: 3,
                            interactive: false,
                        }}
                    />
                    {corners.length >= 2 ? (
                        <Polyline
                            positions={closing}
                            pathOptions={{
                                color,
                                weight: 2,
                                dashArray: "6 6",
                                interactive: false,
                            }}
                        />
                    ) : null}
                    <div className="draw-crosshair" aria-hidden="true" />
                </>
            ) : (
                <Polygon
                    positions={lines.flat()}
                    pathOptions={{
                        color,
                        weight: 3,
                        fillColor: color,
                        fillOpacity: 0.08,
                        interactive: false,
                    }}
                />
            )}
            {mids.map(({ i, at }) => (
                <Marker
                    key={`mid${i}/${corners.length}`}
                    position={toLatLng(at)}
                    icon={midIcon}
                    eventHandlers={{
                        click: () => dispatch({ type: "insert", after: i }),
                    }}
                />
            ))}
            {chosen ? (
                <CircleMarker
                    center={toLatLng(chosen.at)}
                    radius={16}
                    pathOptions={{
                        color: PRIMARY,
                        weight: 3,
                        fillOpacity: 0,
                        interactive: false,
                    }}
                />
            ) : null}
            {corners.map((corner, index) => (
                <CornerHandle
                    key={index}
                    index={index}
                    at={corner.at}
                    count={corners.length}
                    draw={draw}
                    dispatch={dispatch}
                    finish={finish}
                />
            ))}
        </>
    );
}

const NOTES: Record<Note, string> = {
    crossing: "That would make the border cross itself. Try another spot.",
    closingCrosses:
        "The closing edge would cross the border. Undo a point or add another.",
    movedBack: "Moved the point back: the border can't cross itself.",
    removeCrosses: "Removing that point would make edges cross.",
    tooFew: "A border needs at least 3 points.",
    tooMany:
        "That follows too many road bends for one border. Try a shorter stretch or Manual.",
    duplicate: "There is already a point there.",
};

const SNAP_LABEL: Record<SnapMode, string> = {
    highways: "Highways",
    roads: "Major roads",
    manual: "Manual",
};

/** Names the road under a point and the neighboring points that the border reaches along it. */
function onRoads(corners: Corners, index: number, others: number[]): string {
    const names = corners[index].roads.map(({ road }) => road.name);
    const followed = others.flatMap((other) => {
        const path = sharedRoad(corners[index], corners[other]);
        return path ? [`${path.road.name} to point ${other + 1}`] : [];
    });
    return `on ${sentenceList([...new Set(names)])}.${
        followed.length ? ` Border follows ${sentenceList(followed)}.` : ""
    }`;
}

function hint(editor: Editor): string {
    if (editor.note) return NOTES[editor.note];
    const { corners, mode, selected } = editor;
    const n = corners.length;
    if (mode === "draw") {
        if (n === 0)
            return "Tap the map to place the first point, or move the map and use Add point.";
        const snapped = corners[n - 1].roads.length
            ? `Point ${n} is ${onRoads(corners, n - 1, n > 1 ? [n - 2] : [])} `
            : "";
        if (n < 3)
            return `${snapped}Add ${3 - n} more point${n === 2 ? "" : "s"}.`;
        return snapped
            ? `${snapped}Tap the first point to finish.`
            : "Add more points, or tap the first point to finish.";
    }
    if (selected === null)
        return "Drag a point to move it. Tap a + on an edge to add a point.";
    if (corners[selected]?.roads.length)
        return `Point ${selected + 1} selected, ${onRoads(corners, selected, [
            (selected + n - 1) % n,
            (selected + 1) % n,
        ])}`;
    return `Point ${selected + 1} selected. Drag it, move it with arrow keys, or remove it.`;
}

function SnapControl({
    mode,
    onMode,
}: {
    mode: SnapMode;
    onMode: (mode: SnapMode) => void;
}) {
    return (
        <fieldset className="snap-to">
            <legend className="sr-only">Snap to</legend>
            <span className="snap-to__label" aria-hidden>
                Snap to
            </span>
            <div className="segmented">
                {(["highways", "roads", "manual"] as const).map((option) => (
                    <label key={option}>
                        <input
                            type="radio"
                            name="border-snap"
                            value={option}
                            checked={mode === option}
                            onChange={() => onMode(option)}
                        />
                        <span>{SNAP_LABEL[option]}</span>
                    </label>
                ))}
            </div>
        </fieldset>
    );
}

export function BorderBar({
    editor,
    dispatch,
    stats,
    snapTo,
    roads,
    onSnapTo,
    onAddCenter,
    onReset,
    onCancel,
    onFinish,
}: {
    editor: Editor;
    dispatch: Dispatch;
    stats: string;
    snapTo: SnapMode;
    roads: RoadsLoad;
    onSnapTo: (mode: SnapMode) => void;
    onAddCenter: () => void;
    onReset: () => void;
    onCancel: () => void;
    onFinish: () => void;
}) {
    const draw = editor.mode === "draw";
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => heading.current?.focus(), []);
    const roadKind = SNAP_LABEL[snapTo].toLowerCase();
    const canFinish = traceBorder(editor.corners).problem === null;

    return (
        <section className="border-bar" aria-labelledby="border-bar-title">
            <div className="border-bar__head">
                <h2 id="border-bar-title" ref={heading} tabIndex={-1}>
                    {draw ? "Draw border" : "Edit border"}
                </h2>
                <p className="border-bar__stats num">{stats}</p>
            </div>
            <p
                className={`border-bar__hint${editor.note ? " is-problem" : ""}`}
                aria-live="polite"
            >
                {editor.note || roads.status === "ready" ? (
                    hint(editor)
                ) : roads.status === "loading" ? (
                    `Loading ${roadKind}. Until then, points stay where you put them.`
                ) : (
                    <>
                        Couldn&apos;t load {roadKind}. Points stay where you put
                        them.{" "}
                        <button
                            type="button"
                            className="foot-link"
                            onClick={roads.retry}
                        >
                            Try again
                        </button>
                    </>
                )}
            </p>
            <SnapControl mode={snapTo} onMode={onSnapTo} />
            <div className="border-bar__buttons">
                <div className="border-bar__tools">
                    <button
                        type="button"
                        className="secondary"
                        disabled={editor.history.length === 0}
                        onClick={() => dispatch({ type: "undo" })}
                    >
                        <Undo2 aria-hidden size={18} />
                        Undo
                    </button>
                    {draw ? (
                        <button
                            type="button"
                            className="secondary"
                            onClick={onAddCenter}
                        >
                            <Crosshair aria-hidden size={18} />
                            Add point
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                className="secondary"
                                disabled={editor.selected === null}
                                onClick={() =>
                                    editor.selected !== null &&
                                    dispatch({
                                        type: "remove",
                                        index: editor.selected,
                                    })
                                }
                            >
                                <Trash2 aria-hidden size={18} />
                                Remove<span className="sr-only"> point</span>
                            </button>
                            <button
                                type="button"
                                className="secondary"
                                onClick={onReset}
                            >
                                <RotateCcw aria-hidden size={18} />
                                Reset
                            </button>
                        </>
                    )}
                </div>
                <div className="border-bar__actions">
                    <button
                        type="button"
                        className="secondary"
                        onClick={onCancel}
                    >
                        <X aria-hidden size={18} />
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="primary"
                        data-blocked={canFinish ? undefined : ""}
                        onClick={onFinish}
                    >
                        <Check aria-hidden size={18} />
                        Finish
                    </button>
                </div>
            </div>
        </section>
    );
}
