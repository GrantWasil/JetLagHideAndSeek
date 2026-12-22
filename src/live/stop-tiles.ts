import * as L from "leaflet";

import type { TransitStop } from "@/live/transit";

export const INK = "#1f2f3f";
export const PRIMARY = "#1d5fd6";
const DANGER = "#c62828";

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

/** Draws thousands of stops on map tiles and finds the one under a tap. */
export class StopTiles extends L.GridLayer {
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
