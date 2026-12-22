import "leaflet/dist/leaflet.css";
import "./map.css";

import * as L from "leaflet";
import { Maximize2, Minus, Plus, RefreshCw } from "lucide-react";
import {
    type ReactNode,
    type RefObject,
    useCallback,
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
    Polygon,
    Polyline,
    TileLayer,
    useMap,
    useMapEvents,
} from "react-leaflet";

import type { Ring } from "@/live/board";
import { apart, type Box, LABEL_SPACE, MAP_CONTROLS } from "@/live/map-room";
import { StartMarker, type StartPin } from "@/live/StartMarker";
import type { TransitStop } from "@/live/transit";

export interface LatLng {
    lat: number;
    lng: number;
}

export function useMapFocus() {
    return useReducer(
        (_current: LatLng | undefined, { lat, lng }: LatLng) => ({ lat, lng }),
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
    preview?: boolean;
    focusRequest?: LatLng;
    children?: ReactNode;
    excludedIds?: ReadonlySet<string>;
    editingBorder?: boolean;
}

const OSM_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const METERS_PER_MILE = 1609.344;
const INK = "#1f2f3f";
const PRIMARY = "#1d5fd6";
const DANGER = "#c62828";
const WORLD: L.LatLngTuple[] = [
    [-85, -360],
    [85, -360],
    [85, 360],
    [-85, 360],
];
const FIT_EDGE = 12;
const FIT_GAP = 8;
const POINT_RADIUS = 7;
const POINT_STROKE = 2.5;
const POINT_REACH = POINT_RADIUS + POINT_STROKE / 2;
const LABEL_OFFSET = 8;
const LEAFLET_TOOLTIP_ARROW = 6;
const MAP_COVERS = `${MAP_CONTROLS}, .map-legend`;
const LABEL_OBSTACLES = `${MAP_CONTROLS}, .start-pin__star`;

type Side = "top" | "bottom" | "right" | "left";
const OFFSETS: Record<Side, L.PointTuple> = {
    top: [0, -LABEL_OFFSET],
    bottom: [0, LABEL_OFFSET],
    right: [LABEL_OFFSET, 0],
    left: [-LABEL_OFFSET, 0],
};
const SIDES: Side[] = ["top", "bottom", "right", "left"];

type Look = "dim" | "excluded" | "bus" | "rail";
const ORDER: Look[] = ["dim", "excluded", "bus", "rail"];

interface Placed {
    stop: TransitStop;
    zoom0X: number;
    zoom0Y: number;
}

function stopRadius(zoom: number): number {
    return Math.min(7.5, Math.max(4, (zoom - 9) * 1.2 + 2.2));
}

function shape(
    ctx: CanvasRenderingContext2D,
    rail: boolean,
    x: number,
    y: number,
    r: number,
) {
    ctx.beginPath();
    if (rail) ctx.rect(x - r, y - r, r * 2, r * 2);
    else ctx.arc(x, y, r, 0, Math.PI * 2);
}

class StopTiles extends L.GridLayer {
    private isSetup = false;
    private placed: Placed[] = [];
    private stops: readonly TransitStop[] = [];
    private look: (stop: TransitStop) => Look = (stop) => stop.mode;
    private selectedId: string | undefined;
    private readonly tiles = new Map<
        string,
        { canvas: HTMLCanvasElement; coords: L.Coords }
    >();

    constructor(pane: string) {
        super({ pane, updateWhenZooming: false, keepBuffer: 1 });
        this.on("tileunload", (event) => {
            const { coords } = event as L.TileEvent;
            this.tiles.delete(`${coords.x}:${coords.y}:${coords.z}`);
        });
    }

    show(
        stops: readonly TransitStop[],
        possibleIds: ReadonlySet<string> | undefined,
        excludedIds: ReadonlySet<string> | undefined,
        selectedId: string | undefined,
    ) {
        if (stops !== this.stops) {
            this.stops = stops;
            this.placed = stops.map((stop) => {
                const { x, y } = L.CRS.EPSG3857.latLngToPoint(
                    L.latLng(stop.lat, stop.lng),
                    0,
                );
                return { stop, zoom0X: x, zoom0Y: y };
            });
        }
        this.isSetup = excludedIds !== undefined;
        this.look = (stop) => {
            if (excludedIds?.has(stop.id)) return "excluded";
            if (possibleIds && !possibleIds.has(stop.id)) return "dim";
            return stop.mode;
        };
        this.selectedId = selectedId;
        for (const { canvas, coords } of this.tiles.values())
            this.paint(canvas, coords);
    }

    nearest(map: L.Map, at: L.LatLng): TransitStop | undefined {
        const zoom = map.getZoom();
        const scale = 2 ** zoom;
        const target = map.project(at, zoom);
        const reach = Math.max(18, stopRadius(zoom) + 10);
        let best: { stop: TransitStop; score: number } | undefined;
        for (const { stop, zoom0X, zoom0Y } of this.placed) {
            const dx = zoom0X * scale - target.x;
            const dy = zoom0Y * scale - target.y;
            if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
            const distance = Math.hypot(dx, dy);
            if (distance > reach) continue;
            const dim = this.look(stop) === "dim";
            if (dim && this.isSetup && Math.round(zoom) < 12) continue;
            const score = distance + (dim ? reach : 0);
            if (!best || score < best.score) best = { stop, score };
        }
        return best?.stop;
    }

    protected createTile(coords: L.Coords): HTMLElement {
        const canvas = document.createElement("canvas");
        const size = this.getTileSize();
        const ratio = window.devicePixelRatio || 1;
        canvas.width = size.x * ratio;
        canvas.height = size.y * ratio;
        this.tiles.set(`${coords.x}:${coords.y}:${coords.z}`, {
            canvas,
            coords,
        });
        this.paint(canvas, coords);
        return canvas;
    }

    private paint(canvas: HTMLCanvasElement, coords: L.Coords) {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const size = this.getTileSize();
        const ratio = canvas.width / size.x;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, size.x, size.y);
        const scale = 2 ** coords.z;
        const [left, top] = [coords.x * size.x, coords.y * size.y];
        const r = stopRadius(coords.z);
        const margin = r * 2 + 4;
        const groups: Record<
            Look,
            { stop: TransitStop; x: number; y: number }[]
        > = {
            dim: [],
            excluded: [],
            bus: [],
            rail: [],
        };
        let selected: { stop: TransitStop; x: number; y: number } | undefined;
        for (const { stop, zoom0X, zoom0Y } of this.placed) {
            const px = zoom0X * scale - left;
            const py = zoom0Y * scale - top;
            if (
                px < -margin ||
                py < -margin ||
                px > size.x + margin ||
                py > size.y + margin
            )
                continue;
            const item = { stop, x: px, y: py };
            groups[this.look(stop)].push(item);
            if (stop.id === this.selectedId) selected = item;
        }
        for (const look of ORDER) {
            if (look === "dim" && this.isSetup && coords.z < 12) continue;
            for (const { stop, x, y } of groups[look]) {
                const rail = stop.mode === "rail";
                if (look === "dim") {
                    shape(ctx, rail, x, y, Math.max(1.2, r * 0.4));
                    ctx.fillStyle = "rgba(86, 100, 117, 0.3)";
                    ctx.fill();
                    continue;
                }
                const half = rail ? r * 0.95 : r;
                shape(ctx, rail, x, y, half);
                ctx.lineWidth = r > 3 ? 1.5 : 1;
                ctx.strokeStyle = look === "excluded" ? DANGER : "#ffffff";
                ctx.fillStyle =
                    look === "excluded" ? "#ffffff" : rail ? INK : PRIMARY;
                ctx.fill();
                ctx.stroke();
                if (look === "excluded" && r > 2.5) {
                    ctx.beginPath();
                    ctx.moveTo(x - half * 0.6, y + half * 0.6);
                    ctx.lineTo(x + half * 0.6, y - half * 0.6);
                    ctx.stroke();
                }
            }
        }
        if (selected) {
            const rail = selected.stop.mode === "rail";
            shape(ctx, rail, selected.x, selected.y, r + 4);
            ctx.lineWidth = 3;
            ctx.strokeStyle = PRIMARY;
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.stroke();
            shape(ctx, rail, selected.x, selected.y, Math.max(2.5, r - 0.5));
            ctx.fillStyle = rail ? INK : PRIMARY;
            ctx.fill();
        }
    }
}

function StopLayer({
    stops,
    possibleIds,
    excludedIds,
    selectedId,
    onStop,
    onPoint,
}: Pick<
    GameMapProps,
    | "stops"
    | "possibleIds"
    | "excludedIds"
    | "selectedId"
    | "onStop"
    | "onPoint"
>) {
    const map = useMap();
    const layer = useMemo(() => {
        if (!map.getPane("live-stops")) {
            map.createPane("live-stops").style.zIndex = "450";
        }
        return new StopTiles("live-stops");
    }, [map]);
    const handlers = useRef({ onStop, onPoint });
    handlers.current = { onStop, onPoint };

    useEffect(() => {
        layer.addTo(map);
        const click = (event: L.LeafletMouseEvent) => {
            const { onStop, onPoint } = handlers.current;
            const stop = onStop ? layer.nearest(map, event.latlng) : undefined;
            if (stop) onStop?.(stop);
            else onPoint?.({ lat: event.latlng.lat, lng: event.latlng.lng });
        };
        map.on("click", click);
        return () => {
            map.off("click", click);
            layer.remove();
        };
    }, [map, layer]);

    useEffect(() => {
        layer.show(stops, possibleIds, excludedIds, selectedId);
    }, [layer, stops, possibleIds, excludedIds, selectedId]);

    return null;
}

/** Shows all of `bounds`, as large as the space beside the map's overlays allows. */
function fitMap(map: L.Map, bounds: L.LatLngBounds, gap = FIT_GAP) {
    map.invalidateSize();
    const { x: width, y: height } = map.getSize();
    if (width === 0 || height === 0) return;
    const frame = map.getContainer().getBoundingClientRect();
    const edge = Math.min(FIT_EDGE, width / 4, height / 4);
    let inset: Box = { left: edge, top: edge, right: edge, bottom: edge };
    const covers = map
        .getContainer()
        .closest(".game-map")
        ?.parentElement?.querySelectorAll(MAP_COVERS);
    for (const cover of covers ?? []) {
        const box = cover.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const strip: Box = {
            left: box.right - frame.left + gap,
            top: box.bottom - frame.top + gap,
            right: frame.right - box.left + gap,
            bottom: frame.bottom - box.top + gap,
        };
        const share: Box = {
            left: strip.left / width,
            top: strip.top / height,
            right: strip.right / width,
            bottom: strip.bottom / height,
        };
        const side = SIDES.reduce((a, b) => (share[b] < share[a] ? b : a));
        const next = { ...inset, [side]: Math.max(inset[side], strip[side]) };
        const leavesRoom =
            width - next.left - next.right > width / 3 &&
            height - next.top - next.bottom > height / 3;
        if (leavesRoom) inset = next;
    }
    map.fitBounds(bounds, {
        paddingTopLeft: [inset.left, inset.top],
        paddingBottomRight: [inset.right, inset.bottom],
        animate: false,
    });
}

function ViewKeeper({
    bounds,
    editingBorder,
    focusRequest,
    wholeShown,
    showWhole,
}: {
    bounds: L.LatLngBounds;
    editingBorder: boolean;
    focusRequest?: LatLng;
    wholeShown: RefObject<boolean>;
    showWhole: (map: L.Map) => void;
}) {
    const map = useMapEvents({
        movestart: () => {
            wholeShown.current = false;
        },
    });
    const shown = useRef<L.LatLngBounds>(undefined);

    useEffect(() => {
        const changed = !shown.current?.equals(bounds);
        shown.current = bounds;
        map.invalidateSize();
        if (changed || (editingBorder && map.getBounds().contains(bounds)))
            showWhole(map);
    }, [map, bounds, editingBorder, showWhole]);

    useEffect(() => {
        const observer = new ResizeObserver(() => {
            const width = map.getSize().x;
            map.invalidateSize();
            const turned = map.getSize().x !== width;
            if (wholeShown.current && (turned || !editingBorder))
                showWhole(map);
        });
        observer.observe(map.getContainer());
        return () => observer.disconnect();
    }, [map, editingBorder, wholeShown, showWhole]);

    useEffect(() => {
        if (!focusRequest) return;
        const zoom = Math.max(map.getZoom(), 15);
        const still = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        if (still) map.setView(focusRequest, zoom, { animate: false });
        else map.flyTo(focusRequest, zoom, { duration: 0.5 });
    }, [map, focusRequest]);

    return null;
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
    preview = false,
    focusRequest,
    children,
    excludedIds,
    editingBorder = false,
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
    const selected = useMemo(
        () =>
            selectedId
                ? stops.find((stop) => stop.id === selectedId)
                : undefined,
        [stops, selectedId],
    );
    const marks = useMemo(
        () => [...(points ?? []), ...(selected ? [selected] : [])],
        [points, selected],
    );
    const openStops = useMemo(
        () => stops.filter((stop) => possibleIds?.has(stop.id) ?? true),
        [stops, possibleIds],
    );
    const dash = preview ? "6 6" : undefined;
    const wholeShown = useRef(true);

    useEffect(() => {
        // Keep the old streets visible until their replacements load.
        const layer = streets.current;
        const clear = layer?.getEvents?.().viewprereset;
        if (layer && clear) map?.off("viewprereset", clear, layer);
    }, [map, streetAttempt]);

    const showWhole = useCallback(
        (target: L.Map) => {
            fitMap(target, bounds, editingBorder ? FIT_EDGE : FIT_GAP);
            wholeShown.current = true;
        },
        [bounds, editingBorder],
    );

    return (
        <div
            ref={root}
            className="game-map"
            role="region"
            aria-label="Game map"
        >
            <MapContainer
                ref={setMap}
                bounds={bounds}
                fadeAnimation={false}
                zoomAnimation={false}
                zoomControl={false}
                zoomSnap={0}
                minZoom={6}
                maxZoom={19}
                trackResize={false}
                className="game-map__leaflet"
            >
                <ViewKeeper
                    bounds={bounds}
                    editingBorder={editingBorder}
                    focusRequest={focusRequest}
                    wholeShown={wholeShown}
                    showWhole={showWhole}
                />
                <TileLayer
                    key={streetAttempt}
                    ref={streets}
                    eventHandlers={streetEvents}
                    url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                    attribution={OSM_ATTRIBUTION}
                    maxZoom={19}
                    referrerPolicy="strict-origin-when-cross-origin"
                />
                {editingBorder ? (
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
                        <Polygon
                            positions={[WORLD, ring]}
                            pathOptions={{
                                stroke: false,
                                fillColor: INK,
                                fillOpacity: 0.32,
                                interactive: false,
                            }}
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
                {selected && radiusMiles ? (
                    <Circle
                        center={[selected.lat, selected.lng]}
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
                    <Circle
                        key={`c${i}`}
                        center={[circle.lat, circle.lng]}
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
                ))}
                {lines?.map((line, i) => (
                    <Polyline
                        key={`l${i}`}
                        positions={line.map(
                            (p) => [p.lat, p.lng] as L.LatLngTuple,
                        )}
                        pathOptions={{
                            color: INK,
                            weight: 3,
                            dashArray: dash,
                            interactive: false,
                        }}
                    />
                ))}
                <StopLayer
                    stops={stops}
                    possibleIds={possibleIds}
                    excludedIds={excludedIds}
                    selectedId={selectedId}
                    onStop={editingBorder ? undefined : onStop}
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
                    aria-label="Show the whole border"
                    onClick={() => map && showWhole(map)}
                >
                    <Maximize2 aria-hidden size={18} />
                </button>
            </div>
            {preview ? <p className="map-badge">Preview</p> : null}
        </div>
    );
}
