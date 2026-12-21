import "leaflet/dist/leaflet.css";
import "./map.css";

import * as L from "leaflet";
import { Maximize2, Minus, Plus, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
    Circle,
    CircleMarker,
    MapContainer,
    Polygon,
    Polyline,
    TileLayer,
    Tooltip,
    useMap,
} from "react-leaflet";

import type { Ring } from "@/live/board";
import type { TransitStop } from "@/live/transit";

export interface LatLng {
    lat: number;
    lng: number;
}

export interface GameMapProps {
    boundary: Ring;
    stops: readonly TransitStop[];
    /** Stops still in play. Others are dimmed. Omit to show every stop as possible. */
    possibleIds?: ReadonlySet<string>;
    selectedId?: string;
    /** Draws a hiding-zone circle of this radius around the selected stop. */
    radiusMiles?: number;
    onStop?: (stop: TransitStop) => void;
    /** A tap that did not land on a stop, or any tap when `onStop` is omitted. */
    onPoint?: (point: LatLng) => void;
    points?: (LatLng & { label: string })[];
    circles?: (LatLng & { miles: number })[];
    lines?: LatLng[][];
    /** Marks circles and lines as a hypothetical result: dashed and labelled. */
    preview?: boolean;
    /** Moves the view here. Pass a new object to move again. */
    focus?: LatLng;
    /** Extra Leaflet layers, rendered inside the map. */
    children?: ReactNode;
    /** Setup only: stops the organizer removed from the game. */
    excludedIds?: ReadonlySet<string>;
    /** Setup only: a child is reshaping the border, so draw this one as a faint outline and keep the view still. */
    editing?: boolean;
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
const FIT = { padding: [20, 20] as L.PointTuple };

type Look = "dim" | "excluded" | "bus" | "rail";
const ORDER: Look[] = ["dim", "excluded", "bus", "rail"];

interface Placed {
    stop: TransitStop;
    /** Web Mercator pixels at zoom 0. */
    x: number;
    y: number;
}

function stopRadius(zoom: number): number {
    return Math.min(7.5, Math.max(2.6, (zoom - 9) * 1.2 + 2.2));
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

/**
 * Draws stops into canvas tiles, so thousands of stops cost one loop per tile
 * instead of one DOM node or Leaflet layer each.
 */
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
                return { stop, x, y };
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

    /** The stop under a finger at this point, preferring stops still in play. */
    nearest(map: L.Map, at: L.LatLng): TransitStop | undefined {
        const zoom = map.getZoom();
        const scale = 2 ** zoom;
        const target = map.project(at, zoom);
        const reach = Math.max(18, stopRadius(zoom) + 10);
        let best: { stop: TransitStop; score: number } | undefined;
        for (const { stop, x, y } of this.placed) {
            const dx = x * scale - target.x;
            const dy = y * scale - target.y;
            if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
            const distance = Math.hypot(dx, dy);
            if (distance > reach) continue;
            const dim = this.look(stop) === "dim";
            if (dim && this.isSetup && zoom < 12) continue;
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
        for (const { stop, x, y } of this.placed) {
            const px = x * scale - left;
            const py = y * scale - top;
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

/** Keeps the map sized to its box and the border in view when it changes. */
function ViewKeeper({
    bounds,
    editing,
    focus,
}: {
    bounds: L.LatLngBounds;
    editing: boolean;
    focus?: LatLng;
}) {
    const map = useMap();
    const shown = useRef(bounds);

    useEffect(() => {
        let empty = map.getSize().x === 0 || map.getSize().y === 0;
        const observer = new ResizeObserver(() => {
            map.invalidateSize();
            if (empty && map.getSize().x > 0 && map.getSize().y > 0) {
                map.fitBounds(shown.current, FIT);
            }
            empty = map.getSize().x === 0 || map.getSize().y === 0;
        });
        observer.observe(map.getContainer());
        return () => observer.disconnect();
    }, [map]);

    useEffect(() => {
        const changed = !shown.current.equals(bounds);
        if (!editing && !changed) return;
        shown.current = bounds;
        map.invalidateSize();
        if (
            !changed &&
            map.getZoom() >=
                map.getBoundsZoom(
                    bounds,
                    false,
                    L.point(FIT.padding).multiplyBy(2),
                )
        )
            return;
        map.fitBounds(bounds, { ...FIT, animate: false });
    }, [map, bounds, editing]);

    useEffect(() => {
        if (!focus) return;
        const zoom = Math.max(map.getZoom(), 15);
        const still = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        if (still) map.setView(focus, zoom, { animate: false });
        else map.flyTo(focus, zoom, { duration: 0.5 });
    }, [map, focus]);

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
    circles,
    lines,
    preview = false,
    focus,
    children,
    excludedIds,
    editing = false,
}: GameMapProps) {
    const [map, setMap] = useState<L.Map | null>(null);
    const streets = useRef<L.TileLayer>(null);
    const [missingStreets, setMissingStreets] = useState(false);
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
    const dash = preview ? "6 6" : undefined;

    return (
        <div className="game-map" role="region" aria-label="Game map">
            <MapContainer
                ref={setMap}
                bounds={bounds}
                boundsOptions={FIT}
                fadeAnimation={false}
                zoomControl={false}
                minZoom={8}
                maxZoom={19}
                className="game-map__leaflet"
            >
                <TileLayer
                    ref={streets}
                    eventHandlers={streetEvents}
                    url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                    attribution={OSM_ATTRIBUTION}
                    maxZoom={19}
                    referrerPolicy="strict-origin-when-cross-origin"
                />
                {editing ? (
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
                                fillOpacity: 0.18,
                                interactive: false,
                            }}
                        />
                        <Polyline
                            positions={ring}
                            pathOptions={{
                                color: INK,
                                weight: 3,
                                opacity: 0.9,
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
                    onStop={editing ? undefined : onStop}
                    onPoint={onPoint}
                />
                {points?.map((point, i) => (
                    <CircleMarker
                        key={`p${i}`}
                        center={[point.lat, point.lng]}
                        radius={7}
                        pane="markerPane"
                        pathOptions={{
                            color: "#ffffff",
                            weight: 2.5,
                            fillColor: INK,
                            fillOpacity: 1,
                            interactive: false,
                        }}
                    >
                        <Tooltip
                            permanent
                            direction="top"
                            offset={[0, -8]}
                            className="map-label"
                        >
                            {point.label}
                        </Tooltip>
                    </CircleMarker>
                ))}
                <ViewKeeper bounds={bounds} editing={editing} focus={focus} />
                {children}
            </MapContainer>
            {missingStreets && (
                <button
                    type="button"
                    className="secondary map-retry"
                    onClick={() => streets.current?.redraw()}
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
                    onClick={() => map?.fitBounds(bounds, FIT)}
                >
                    <Maximize2 aria-hidden size={18} />
                </button>
            </div>
            {preview ? <p className="map-badge">Preview</p> : null}
        </div>
    );
}
