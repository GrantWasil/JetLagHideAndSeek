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
    type Editor,
    type EditorAction,
    isClosable,
    type Note,
} from "@/live/setup/border";

const INK = "#1f2f3f";
const PRIMARY = "#1d5fd6";
const DANGER = "#c62828";

type Dispatch = (action: EditorAction) => void;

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

function Corner({
    index,
    corner,
    count,
    draw,
    dispatch,
    finish,
}: {
    index: number;
    corner: Point;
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
            position={[corner[1], corner[0]]}
            icon={cornerIcon(index, count, draw && index === 0)}
            draggable={!draw}
            autoPan
            eventHandlers={handlers}
        />
    );
}

/** Map layers for reshaping or drawing the border. Render inside `GameMap`. */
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
                const [lng, lat] = current.current.corners[index];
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
    const latLngs = corners.map(([lng, lat]) => [lat, lng] as L.LatLngTuple);
    const color = draw || isClosable(corners) ? INK : DANGER;
    const mids = draw
        ? []
        : corners.flatMap((a, i) => {
              const b = corners[(i + 1) % corners.length];
              const length = map
                  .project([a[1], a[0]], zoom)
                  .distanceTo(map.project([b[1], b[0]], zoom));
              return length < 64
                  ? []
                  : [{ i, lat: (a[1] + b[1]) / 2, lng: (a[0] + b[0]) / 2 }];
          });
    const chosen = selected === null ? undefined : corners[selected];

    return (
        <>
            {draw ? (
                <>
                    <Polyline
                        positions={latLngs}
                        pathOptions={{ color, weight: 3, interactive: false }}
                    />
                    {corners.length >= 2 ? (
                        <Polyline
                            positions={[
                                latLngs[latLngs.length - 1],
                                latLngs[0],
                            ]}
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
                    positions={latLngs}
                    pathOptions={{
                        color,
                        weight: 3,
                        fillColor: color,
                        fillOpacity: 0.08,
                        interactive: false,
                    }}
                />
            )}
            {mids.map(({ i, lat, lng }) => (
                <Marker
                    key={`mid${i}/${corners.length}`}
                    position={[lat, lng]}
                    icon={midIcon}
                    eventHandlers={{
                        click: () => dispatch({ type: "insert", after: i }),
                    }}
                />
            ))}
            {chosen ? (
                <CircleMarker
                    center={[chosen[1], chosen[0]]}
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
                <Corner
                    key={index}
                    index={index}
                    corner={corner}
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
    duplicate: "There is already a point there.",
};

function hint(editor: Editor): string {
    if (editor.note) return NOTES[editor.note];
    if (editor.mode === "draw") {
        const n = editor.corners.length;
        if (n === 0)
            return "Tap the map to place the first point, or move the map and use Add point.";
        if (n < 3) return `Add ${3 - n} more point${n === 2 ? "" : "s"}.`;
        return "Add more points, or tap the first point to finish.";
    }
    if (editor.selected !== null) {
        return `Point ${editor.selected + 1} selected. Drag it, move it with arrow keys, or remove it.`;
    }
    return "Drag a point to move it. Tap a + on an edge to add a point.";
}

/** The panel that replaces setup controls while the border is edited. */
export function BorderBar({
    editor,
    dispatch,
    stats,
    onAddCenter,
    onReset,
    onCancel,
    onFinish,
}: {
    editor: Editor;
    dispatch: Dispatch;
    stats: string;
    onAddCenter: () => void;
    onReset: () => void;
    onCancel: () => void;
    onFinish: () => void;
}) {
    const draw = editor.mode === "draw";
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => heading.current?.focus(), []);
    const canFinish = draw
        ? editor.corners.length >= 3
        : isClosable(editor.corners);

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
                {hint(editor)}
            </p>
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
                <button type="button" className="secondary" onClick={onCancel}>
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
        </section>
    );
}
