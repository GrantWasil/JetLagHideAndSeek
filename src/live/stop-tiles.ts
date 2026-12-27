import * as L from "leaflet";

import type { TransitStop } from "@/live/transit";

export const INK = "#1f2f3f";
export const PRIMARY = "#1d5fd6";
const DANGER = "#c62828";
const REACHED = "#007f26";

export const DIM_ZOOM = 12;
const CROSS_GAP = 14;

export type Look =
    | "dim"
    | "reached"
    | "out"
    | "ruledOut"
    | "excluded"
    | "bus"
    | "rail";
const ORDER: Look[] = [
    "dim",
    "reached",
    "out",
    "ruledOut",
    "excluded",
    "bus",
    "rail",
];

interface Placed {
    stop: TransitStop;
    zoom0X: number;
    zoom0Y: number;
}

function stopRadius(zoom: number): number {
    return Math.min(7.5, Math.max(4, (zoom - 9) * 1.2 + 2.2));
}

export function stopRadiusOnMap(map: L.Map): number {
    const zoom = map.getZoom();
    const tileZoom = Math.round(zoom);
    return stopRadius(tileZoom) * map.getZoomScale(zoom, tileZoom);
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

function drawCross(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
) {
    const arm = r * 0.7;
    ctx.beginPath();
    ctx.moveTo(x - arm, y - arm);
    ctx.lineTo(x + arm, y + arm);
    ctx.moveTo(x - arm, y + arm);
    ctx.lineTo(x + arm, y - arm);
    ctx.lineCap = "round";
    ctx.lineWidth = 5.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
}

function drawStop(
    ctx: CanvasRenderingContext2D,
    look: Look,
    rail: boolean,
    x: number,
    y: number,
    r: number,
) {
    if (look === "out") return drawCross(ctx, x, y, r);
    if (look === "dim") {
        shape(ctx, rail, x, y, Math.max(1.2, r * 0.4));
        ctx.fillStyle = "rgba(86, 100, 117, 0.3)";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
        ctx.stroke();
        return;
    }
    if (look === "reached") {
        shape(ctx, false, x, y, r * 0.5);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.fillStyle = REACHED;
        ctx.fill();
        return;
    }
    const half = rail ? r * 0.95 : r;
    const filled = look === "bus" || look === "rail";
    shape(ctx, rail, x, y, half);
    ctx.lineWidth = r > 3 ? 1.5 : 1;
    ctx.strokeStyle = filled ? "#ffffff" : look === "excluded" ? DANGER : INK;
    ctx.fillStyle = !filled ? "#ffffff" : rail ? INK : PRIMARY;
    ctx.fill();
    ctx.stroke();
    if (look === "excluded" && r > 2.5) {
        ctx.beginPath();
        ctx.moveTo(x - half * 0.6, y + half * 0.6);
        ctx.lineTo(x + half * 0.6, y - half * 0.6);
        ctx.stroke();
    }
}

export class StopTiles extends L.GridLayer {
    private placed: Placed[] = [];
    private stops: readonly TransitStop[] = [];
    private look: (stop: TransitStop) => Look = (stop) => stop.mode;
    private dimZoom = 0;
    private selectedId: string | undefined;
    private readonly crowded = new Map<number, ReadonlySet<TransitStop>>();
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
        look: (stop: TransitStop) => Look,
        selectedId?: string,
        dimZoom = 0,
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
        this.look = look;
        this.dimZoom = dimZoom;
        this.selectedId = selectedId;
        this.crowded.clear();
        for (const { canvas, coords } of this.tiles.values())
            this.paint(canvas, coords);
    }

    nearest(map: L.Map, at: L.LatLng): TransitStop | undefined {
        const zoom = map.getZoom();
        const scale = 2 ** zoom;
        const target = map.project(at, zoom);
        const reach = Math.max(18, stopRadius(zoom) + 10);
        const crowded = this.crowdedAt(Math.round(zoom));
        let best: { stop: TransitStop; score: number } | undefined;
        for (const { stop, zoom0X, zoom0Y } of this.placed) {
            const dx = zoom0X * scale - target.x;
            const dy = zoom0Y * scale - target.y;
            if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
            const distance = Math.hypot(dx, dy);
            if (distance > reach) continue;
            const look = this.look(stop);
            if (look === "dim" && Math.round(zoom) < this.dimZoom) continue;
            if (crowded.has(stop)) continue;
            const minor = look === "dim" || look === "reached";
            const score = distance + (minor ? reach : 0);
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

    private crowdedAt(zoom: number): ReadonlySet<TransitStop> {
        const known = this.crowded.get(zoom);
        if (known) return known;
        const gap = CROSS_GAP / 2 ** zoom;
        const isCross = ({ stop }: Placed) =>
            stop.id !== this.selectedId && this.look(stop) === "out";
        const crosses = this.placed.filter(isCross);
        const shown = crosses.length
            ? this.placed.filter((item) => !isCross(item))
            : [];
        const crowded = new Set<TransitStop>();
        for (const cross of crosses) {
            const near = shown.some(
                (item) =>
                    Math.hypot(
                        item.zoom0X - cross.zoom0X,
                        item.zoom0Y - cross.zoom0Y,
                    ) < gap,
            );
            if (near) crowded.add(cross.stop);
            else shown.push(cross);
        }
        this.crowded.set(zoom, crowded);
        return crowded;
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
            reached: [],
            out: [],
            ruledOut: [],
            excluded: [],
            bus: [],
            rail: [],
        };
        let selected: { stop: TransitStop; x: number; y: number } | undefined;
        const crowded = this.crowdedAt(coords.z);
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
            if (crowded.has(stop)) continue;
            const item = { stop, x: px, y: py };
            groups[this.look(stop)].push(item);
            if (stop.id === this.selectedId) selected = item;
        }
        for (const look of ORDER) {
            if (look === "dim" && coords.z < this.dimZoom) continue;
            for (const { stop, x, y } of groups[look])
                drawStop(ctx, look, stop.mode === "rail", x, y, r);
        }
        if (selected) {
            const { stop, x, y } = selected;
            const look = this.look(stop);
            const rail = stop.mode === "rail";
            shape(ctx, rail, x, y, r + 4);
            ctx.lineWidth = 3;
            ctx.strokeStyle = PRIMARY;
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.stroke();
            drawStop(ctx, look === "dim" ? stop.mode : look, rail, x, y, r);
        }
    }
}
