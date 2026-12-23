import "leaflet/dist/leaflet.css";
import "./map.css";

import * as L from "leaflet";
import { Maximize2, Minus, Plus, RefreshCw } from "lucide-react";
import {
    Fragment,
    type ReactNode,
    type RefObject,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";
import {
    Circle,
    CircleMarker,
    MapContainer,
    Pane,
    Polyline,
    TileLayer,
    useMap,
    useMapEvents,
} from "react-leaflet";

import type { Ring } from "@/live/board";
import { BorderShade } from "@/live/BorderShade";
import type { MapLine } from "@/live/inspection";
import { type FocusRequest, MapCamera } from "@/live/map-camera";
import { MAP_PANES, mapPane } from "@/live/map-panes";
import { apart, type Box, LABEL_SPACE, MAP_CONTROLS } from "@/live/map-room";
import { StartMarker, type StartPin } from "@/live/StartMarker";
import { DIM_ZOOM, INK, PRIMARY, StopTiles } from "@/live/stop-tiles";
import type { TransitStop } from "@/live/transit";

export interface LatLng {
    lat: number;
    lng: number;
}

export function useMapFocus() {
    return useReducer(
        (
            _current: FocusRequest | undefined,
            next: FocusRequest,
        ): FocusRequest => ({ ...next }),
        undefined,
    );
}

export interface GameMapProps {
    boundary: Ring;
    stops: readonly TransitStop[];
    possibleIds?: ReadonlySet<string>;
    selectedId?: string;
    radiusMiles?: number;
    onStop?: (stop: TransitStop) => void;
    onPoint?: (point: LatLng) => void;
    points?: (LatLng & { label: string })[];
    start?: StartPin;
    circles?: (LatLng & { miles: number })[];
    lines?: LatLng[][];
    line?: MapLine;
    onCloseLine?: () => void;
    preview?: boolean;
    focusRequest?: FocusRequest;
    children?: ReactNode;
    excludedIds?: ReadonlySet<string>;
    /** Stops to mark as in reach when they aren't in `possibleIds`. */
    reachedIds?: ReadonlySet<string>;
    editingBorder?: boolean;
    editRing?: Ring;
    hideOutside?: boolean;
}

const OSM_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const METERS_PER_MILE = 1609.344;
const NO_ROUTE_COLOR = "#566475";
const POINT_RADIUS = 7;
const POINT_STROKE = 2.5;
const POINT_REACH = POINT_RADIUS + POINT_STROKE / 2;
const LABEL_OFFSET = 8;
const LEAFLET_TOOLTIP_ARROW = 6;
const LINE_MARGIN = 0.03;
const LABEL_OBSTACLES = `${MAP_CONTROLS}, .start-pin__star`;

type Side = "top" | "bottom" | "right" | "left";
const OFFSETS: Record<Side, L.PointTuple> = {
    top: [0, -LABEL_OFFSET],
    bottom: [0, LABEL_OFFSET],
    right: [LABEL_OFFSET, 0],
    left: [-LABEL_OFFSET, 0],
};
const SIDES: Side[] = ["top", "bottom", "right", "left"];

function clueCasing(weight: number): L.PathOptions {
    return {
        color: "#ffffff",
        weight: weight + 3,
        fill: false,
        interactive: false,
    };
}

function stopPane(map: L.Map, name: "live-stops" | "live-line-stops"): string {
    mapPane(map, name);
    return name;
}

function StopLayer({
    stops,
    possibleIds,
    excludedIds,
    reachedIds,
    selectedId,
    line,
    onStop,
    onCloseLine,
    onPoint,
}: Pick<
    GameMapProps,
    | "stops"
    | "possibleIds"
    | "excludedIds"
    | "reachedIds"
    | "selectedId"
    | "line"
    | "onStop"
    | "onCloseLine"
    | "onPoint"
>) {
    const map = useMap();
    const [board, onLine] = useMemo(
        () => [
            new StopTiles(stopPane(map, "live-stops")),
            new StopTiles(stopPane(map, "live-line-stops")),
        ],
        [map],
    );
    const handlers = useRef({ line, onStop, onCloseLine, onPoint });
    handlers.current = { line, onStop, onCloseLine, onPoint };

    useEffect(() => {
        board.addTo(map);
        onLine.addTo(map);
        const click = ({ latlng, originalEvent }: L.LeafletMouseEvent) => {
            const doubleTap =
                originalEvent.detail > 1 && map.doubleClickZoom.enabled();
            if (doubleTap) return;
            const { line, onStop, onCloseLine, onPoint } = handlers.current;
            if (line) return onCloseLine?.();
            const stop = onStop && board.nearest(map, latlng);
            if (stop) onStop(stop);
            else onPoint?.({ lat: latlng.lat, lng: latlng.lng });
        };
        map.on("click", click);
        return () => {
            map.off("click", click);
            board.remove();
            onLine.remove();
        };
    }, [map, board, onLine]);

    const boardSelection = line ? undefined : selectedId;
    useEffect(() => {
        board.show(
            stops,
            (stop) => {
                if (excludedIds?.has(stop.id)) return "excluded";
                if (possibleIds && !possibleIds.has(stop.id))
                    return reachedIds?.has(stop.id) ? "reached" : "dim";
                return stop.mode;
            },
            boardSelection,
            excludedIds ? DIM_ZOOM : 0,
        );
    }, [board, stops, possibleIds, excludedIds, reachedIds, boardSelection]);

    useEffect(() => {
        onLine.show(
            line?.stops ?? [],
            (stop) => {
                const state = line?.stateOf(stop.id) ?? "in";
                return state === "in" ? stop.mode : state;
            },
            selectedId,
        );
    }, [onLine, line, selectedId]);

    return null;
}

function ViewKeeper({
    camera,
    bounds,
    fitBounds,
    editingBorder,
    focusRequest,
    line,
}: {
    camera: MapCamera;
    bounds: L.LatLngBounds;
    fitBounds: L.LatLngBounds;
    editingBorder: boolean;
    focusRequest?: FocusRequest;
    line?: MapLine;
}) {
    const map = useMapEvents({ movestart: () => camera.onMoveStart() });
    const shown = useRef<L.LatLngBounds>(undefined);
    const routeId = line?.route.id;
    const full = line?.full;

    useEffect(() => {
        if (routeId) camera.openLine();
        else camera.closeLine();
    }, [camera, routeId]);

    useEffect(() => {
        if (full)
            camera.fitLine(
                L.latLngBounds([...full.paths.flat(), ...full.stops]).pad(
                    LINE_MARGIN,
                ),
            );
    }, [camera, full]);

    useEffect(() => {
        const changed = !shown.current?.equals(bounds);
        shown.current = bounds;
        map.invalidateSize();
        if (changed || (editingBorder && map.getBounds().contains(bounds)))
            camera.showWhole(bounds, editingBorder);
    }, [map, camera, bounds, editingBorder]);

    useEffect(() => {
        const observer = new ResizeObserver(() => camera.resize(editingBorder));
        observer.observe(map.getContainer());
        return () => observer.disconnect();
    }, [map, camera, editingBorder]);

    useEffect(() => {
        if (!focusRequest) return;
        if ("wholeBorder" in focusRequest)
            camera.showWhole(fitBounds, editingBorder);
        else camera.focus(focusRequest);
    }, [camera, focusRequest]);

    return null;
}

function LinePath({ route, full }: Required<Pick<MapLine, "route" | "full">>) {
    const strokes = [
        { color: "#ffffff", weight: 9 },
        { color: INK, weight: 5.5 },
        {
            color: route.color ? `#${route.color}` : NO_ROUTE_COLOR,
            weight: 3.5,
        },
    ];
    return strokes.map(({ color, weight }) => (
        <Polyline
            key={weight}
            positions={full.paths}
            pathOptions={{ color, weight, interactive: false }}
        />
    ));
}

function labelBox(
    { x, y }: L.Point,
    [width, height]: [number, number],
    side: Side,
): Box {
    const reach = LABEL_OFFSET + LEAFLET_TOOLTIP_ARROW;
    const left =
        side === "right"
            ? x + reach
            : side === "left"
              ? x - reach - width
              : x - width / 2;
    const top =
        side === "bottom"
            ? y + reach
            : side === "top"
              ? y - reach - height
              : y - height / 2;
    return { left, top, right: left + width, bottom: top + height };
}

function PointLabels({
    points,
    root,
    missingStreets,
}: {
    points: NonNullable<GameMapProps["points"]>;
    root: RefObject<HTMLDivElement | null>;
    missingStreets: boolean;
}) {
    const map = useMap();

    useEffect(() => {
        const labels = points
            .filter(({ label }) => label.trim())
            .map((point) => ({
                point,
                tip: L.tooltip({
                    permanent: true,
                    direction: "top",
                    offset: OFFSETS.top,
                    className: "map-label",
                })
                    .setLatLng(point)
                    .setContent(
                        Object.assign(document.createElement("span"), {
                            textContent: point.label,
                        }),
                    )
                    .addTo(map),
            }));

        const arrange = () => {
            const origin = map.getContainer().getBoundingClientRect();
            const view = map.getSize();
            const taken: Box[] = points.map((point) => {
                const { x, y } = map.latLngToContainerPoint(point);
                return {
                    left: x - POINT_REACH,
                    top: y - POINT_REACH,
                    right: x + POINT_REACH,
                    bottom: y + POINT_REACH,
                };
            });
            for (const control of root.current?.querySelectorAll(
                LABEL_OBSTACLES,
            ) ?? []) {
                const box = control.getBoundingClientRect();
                if (box.width === 0 || box.height === 0) continue;
                taken.push({
                    left: box.left - origin.left,
                    top: box.top - origin.top,
                    right: box.right - origin.left,
                    bottom: box.bottom - origin.top,
                });
            }
            const sides = labels.map(({ point, tip }) => {
                const element = tip.getElement();
                if (!element) return undefined;
                const anchor = map.latLngToContainerPoint(point);
                const size: [number, number] = [
                    element.offsetWidth,
                    element.offsetHeight,
                ];
                const side = SIDES.find((side) => {
                    const box = labelBox(anchor, size, side);
                    return (
                        box.left >= LABEL_SPACE &&
                        box.top >= LABEL_SPACE &&
                        box.right <= view.x - LABEL_SPACE &&
                        box.bottom <= view.y - LABEL_SPACE &&
                        taken.every((other) => apart(box, other))
                    );
                });
                if (side) taken.push(labelBox(anchor, size, side));
                return side;
            });
            labels.forEach(({ tip }, i) => {
                const side = sides[i];
                tip.getElement()?.classList.toggle("map-label--hidden", !side);
                if (side && side !== tip.options.direction) {
                    L.setOptions(tip, {
                        direction: side,
                        offset: OFFSETS[side],
                    });
                    tip.update();
                }
            });
        };

        arrange();
        map.on("moveend resize startplaced", arrange);
        return () => {
            map.off("moveend resize startplaced", arrange);
            for (const { tip } of labels) tip.remove();
        };
    }, [map, points, root, missingStreets]);

    return null;
}

function toLatLngs(ring: Ring): L.LatLngTuple[] {
    return ring.map(([lng, lat]) => [lat, lng]);
}

export function GameMap({
    boundary,
    stops,
    possibleIds,
    selectedId,
    radiusMiles,
    onStop,
    onPoint,
    points,
    start,
    circles,
    lines,
    line,
    onCloseLine,
    preview = false,
    focusRequest,
    children,
    excludedIds,
    reachedIds,
    editingBorder = false,
    editRing,
    hideOutside = false,
}: GameMapProps) {
    const [map, setMap] = useState<L.Map | null>(null);
    const root = useRef<HTMLDivElement>(null);
    const streets = useRef<L.TileLayer>(null);
    const [missingStreets, setMissingStreets] = useState(false);
    const [streetAttempt, retryStreets] = useReducer((n: number) => n + 1, 0);
    const streetEvents = useMemo(
        () => ({
            load() {
                const layer = streets.current?.getContainer();
                if (layer)
                    setMissingStreets(
                        !layer.querySelector("img.leaflet-tile-loaded"),
                    );
            },
        }),
        [],
    );
    const ring = useMemo(() => toLatLngs(boundary), [boundary]);
    const bounds = useMemo(() => L.latLngBounds(ring), [ring]);
    const draftRing = useMemo(
        () => editRing && toLatLngs(editRing),
        [editRing],
    );
    const fitBounds = useMemo(() => {
        if (draftRing) return L.latLngBounds(draftRing);
        if (!reachedIds) return bounds;
        const all = L.latLngBounds(ring);
        for (const stop of stops) if (reachedIds.has(stop.id)) all.extend(stop);
        return all;
    }, [draftRing, bounds, ring, reachedIds, stops]);
    const selected = useMemo(
        () =>
            selectedId
                ? (line?.stops ?? stops).find((stop) => stop.id === selectedId)
                : undefined,
        [stops, line, selectedId],
    );
    const zone =
        selected && line?.stateOf(selected.id) !== "out" ? selected : undefined;
    const marks = useMemo(
        () => [...(points ?? []), ...(selected ? [selected] : [])],
        [points, selected],
    );
    const openStops = useMemo(
        () =>
            line?.stops ??
            stops.filter((stop) => possibleIds?.has(stop.id) ?? true),
        [stops, possibleIds, line],
    );
    const dash = preview ? "6 6" : undefined;
    const camera = useMemo(() => map && new MapCamera(map), [map]);

    useEffect(() => {
        // Keep the old streets visible until their replacements load.
        const layer = streets.current;
        const clear = layer?.getEvents?.().viewprereset;
        if (layer && clear) map?.off("viewprereset", clear, layer);
    }, [map, streetAttempt]);

    return (
        <div
            ref={root}
            className="game-map"
            data-showing-line={line ? "" : undefined}
            role="region"
            aria-label="Game map"
        >
            <MapContainer
                ref={setMap}
                bounds={bounds}
                fadeAnimation={false}
                inertiaMaxSpeed={650}
                zoomAnimation={false}
                zoomControl={false}
                zoomSnap={0}
                minZoom={6}
                maxZoom={19}
                trackResize={false}
                className="game-map__leaflet"
            >
                {camera ? (
                    <ViewKeeper
                        camera={camera}
                        bounds={bounds}
                        fitBounds={fitBounds}
                        editingBorder={editingBorder}
                        focusRequest={focusRequest}
                        line={line}
                    />
                ) : null}
                <TileLayer
                    key={streetAttempt}
                    ref={streets}
                    eventHandlers={streetEvents}
                    url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                    attribution={OSM_ATTRIBUTION}
                    maxZoom={19}
                    referrerPolicy="strict-origin-when-cross-origin"
                />
                {draftRing ? (
                    <BorderShade ring={draftRing} mode="editing" />
                ) : editingBorder ? (
                    <Polyline
                        positions={ring}
                        pathOptions={{
                            color: INK,
                            weight: 2,
                            opacity: 0.5,
                            dashArray: "4 6",
                            interactive: false,
                        }}
                    />
                ) : (
                    <>
                        <BorderShade
                            ring={ring}
                            mode={hideOutside && !line ? "playing" : "preview"}
                        />
                        <Polyline
                            positions={ring}
                            pathOptions={{
                                color: "#ffffff",
                                weight: 8,
                                opacity: 1,
                                interactive: false,
                            }}
                        />
                        <Polyline
                            positions={ring}
                            pathOptions={{
                                color: INK,
                                weight: 4,
                                opacity: 1,
                                interactive: false,
                            }}
                        />
                    </>
                )}
                {zone && radiusMiles ? (
                    <Circle
                        center={[zone.lat, zone.lng]}
                        radius={radiusMiles * METERS_PER_MILE}
                        pathOptions={{
                            color: PRIMARY,
                            weight: 2,
                            fillColor: PRIMARY,
                            fillOpacity: 0.1,
                            interactive: false,
                        }}
                    />
                ) : null}
                {circles?.map((circle, i) => (
                    <Fragment key={`c${i}`}>
                        <Circle
                            center={circle}
                            radius={circle.miles * METERS_PER_MILE}
                            pathOptions={clueCasing(2)}
                        />
                        <Circle
                            center={circle}
                            radius={circle.miles * METERS_PER_MILE}
                            pathOptions={{
                                color: INK,
                                weight: 2,
                                dashArray: dash,
                                fillColor: INK,
                                fillOpacity: 0.06,
                                interactive: false,
                            }}
                        />
                    </Fragment>
                ))}
                {lines?.map((line, i) => (
                    <Fragment key={`l${i}`}>
                        <Polyline
                            positions={line}
                            pathOptions={clueCasing(3)}
                        />
                        <Polyline
                            positions={line}
                            pathOptions={{
                                color: INK,
                                weight: 3,
                                dashArray: dash,
                                interactive: false,
                            }}
                        />
                    </Fragment>
                ))}
                <Pane
                    name="live-line"
                    style={{ zIndex: MAP_PANES["live-line"] }}
                >
                    {line?.full ? (
                        <LinePath route={line.route} full={line.full} />
                    ) : null}
                </Pane>
                <StopLayer
                    stops={stops}
                    possibleIds={possibleIds}
                    excludedIds={excludedIds}
                    reachedIds={reachedIds}
                    selectedId={selectedId}
                    line={line}
                    onStop={editingBorder ? undefined : onStop}
                    onCloseLine={onCloseLine}
                    onPoint={onPoint}
                />
                {points?.map((point, i) => (
                    <CircleMarker
                        key={`p${i}`}
                        center={[point.lat, point.lng]}
                        radius={POINT_RADIUS}
                        pane="markerPane"
                        pathOptions={{
                            color: "#ffffff",
                            weight: POINT_STROKE,
                            fillColor: INK,
                            fillOpacity: 1,
                            interactive: false,
                        }}
                    />
                ))}
                {points ? (
                    <PointLabels
                        points={points}
                        root={root}
                        missingStreets={missingStreets}
                    />
                ) : null}
                {start ? (
                    <StartMarker
                        start={start}
                        marks={marks}
                        stops={openStops}
                        root={root}
                        missingStreets={missingStreets}
                    />
                ) : null}
                {children}
            </MapContainer>
            {missingStreets && (
                <button
                    type="button"
                    className="secondary map-retry"
                    onClick={retryStreets}
                >
                    <RefreshCw aria-hidden size={16} />
                    Retry street map
                </button>
            )}
            <div className="map-tools">
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Zoom in"
                    onClick={() => map?.zoomIn()}
                >
                    <Plus aria-hidden size={20} />
                </button>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Zoom out"
                    onClick={() => map?.zoomOut()}
                >
                    <Minus aria-hidden size={20} />
                </button>
                <button
                    type="button"
                    className="icon-button"
                    aria-label={
                        reachedIds
                            ? "Show all stops in reach"
                            : "Show the whole border"
                    }
                    onClick={() => camera?.showWhole(fitBounds, editingBorder)}
                >
                    <Maximize2 aria-hidden size={18} />
                </button>
            </div>
            {preview ? <p className="map-badge">Preview</p> : null}
        </div>
    );
}
