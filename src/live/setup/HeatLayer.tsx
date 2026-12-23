import * as L from "leaflet";
import { useEffect } from "react";
import { useMap } from "react-leaflet";

import type { Ring } from "@/live/board";
import { mapPane } from "@/live/map-panes";
import { heatColor, heatLevel, type HeatStop } from "@/live/setup/heat";

const PANE = "live-heat";
const VIEW_PADDING = 0.25;
const EQUATOR_M = 40_075_017;

export const HEAT_OPACITY = 0.56;
const SPREAD_M = 450;
const MIN_SPREAD_PX = 5;
const FADE = [1.2, 2.8] as const;
const SQUARED_SPREADS_PER_LEVEL = 0.3;
const SOFTEN = 0.4;

type Spot = { x: number; y: number; level: number };

function blur(
    cells: Float32Array,
    cols: number,
    rows: number,
    radius: number,
): Float32Array {
    const across = [cols, 1, rows, cols];
    const down = [rows, cols, cols, 1];
    let from = cells;
    for (const [length, step, count, stride] of [across, down, across, down]) {
        const to = new Float32Array(from.length);
        for (let line = 0; line < count; line++) {
            const first = line * stride;
            let sum = 0;
            for (let i = 0; i < Math.min(radius, length); i++)
                sum += from[first + i * step];
            for (let i = 0; i < length; i++) {
                if (i + radius < length)
                    sum += from[first + (i + radius) * step];
                if (i > radius) sum -= from[first + (i - radius - 1) * step];
                const width =
                    Math.min(i + radius, length - 1) -
                    Math.max(i - radius, 0) +
                    1;
                to[first + i * step] = sum / width;
            }
        }
        from = to;
    }
    return from;
}

function heatImage(
    spots: readonly Spot[],
    { x: width, y: height }: L.Point,
    spread: number,
) {
    const cell = Math.min(12, Math.max(2, spread / 6));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const nearest = new Float32Array(cols * rows).fill(Infinity);
    const bid = new Float32Array(cols * rows).fill(-Infinity);
    const levels = new Float32Array(cols * rows);
    const reach = (FADE[1] * spread) / cell;
    const perSpread = cell / spread;
    for (const { x, y, level } of spots) {
        const [atCol, atRow] = [x / cell - 0.5, y / cell - 0.5];
        const lastCol = Math.min(cols - 1, Math.floor(atCol + reach));
        const lastRow = Math.min(rows - 1, Math.floor(atRow + reach));
        const firstCol = Math.max(0, Math.ceil(atCol - reach));
        for (
            let row = Math.max(0, Math.ceil(atRow - reach));
            row <= lastRow;
            row++
        ) {
            const down = ((row - atRow) * perSpread) ** 2;
            for (let col = firstCol; col <= lastCol; col++) {
                const i = row * cols + col;
                const away = down + ((col - atCol) * perSpread) ** 2;
                if (away < nearest[i]) nearest[i] = away;
                const score = level * SQUARED_SPREADS_PER_LEVEL - away;
                if (score > bid[i]) {
                    bid[i] = score;
                    levels[i] = level;
                }
            }
        }
    }

    const cover = nearest.map((away) => {
        const left = (FADE[1] - Math.sqrt(away)) / (FADE[1] - FADE[0]);
        const t = Math.min(1, Math.max(0, left));
        return t * t * (3 - 2 * t);
    });
    const radius = Math.max(1, Math.round((SOFTEN * spread) / cell));
    const soft = blur(cover, cols, rows, radius);
    const softLevels = blur(
        levels.map((level, i) => level * cover[i]),
        cols,
        rows,
        radius,
    );

    const image = new ImageData(cols, rows);
    soft.forEach((opacity, i) => {
        if (opacity < 0.004) return;
        image.data.set(heatColor(softLevels[i] / opacity), i * 4);
        image.data[i * 4 + 3] = opacity * HEAT_OPACITY * 255;
    });
    const small = document.createElement("canvas");
    [small.width, small.height] = [cols, rows];
    small.getContext("2d")?.putImageData(image, 0, 0);
    return { small, width: cols * cell, height: rows * cell };
}

export function HeatLayer({
    stops,
    boundary,
}: {
    stops: readonly HeatStop[];
    boundary?: Ring;
}) {
    const map = useMap();
    useEffect(() => {
        if (stops.length === 0) return;
        const pane = mapPane(map, PANE);
        pane.style.pointerEvents = "none";
        pane.style.mixBlendMode = "multiply";
        const canvas = L.DomUtil.create("canvas", "", pane);
        canvas.style.transformOrigin = "0 0";
        const ctx = canvas.getContext("2d");
        if (!ctx) return () => canvas.remove();

        const zoom0 = (lat: number, lng: number) =>
            L.CRS.EPSG3857.latLngToPoint(L.latLng(lat, lng), 0);
        const placed = stops.map((stop) => ({
            at: zoom0(stop.lat, stop.lng),
            level: heatLevel(stop),
        }));
        const ring = boundary?.map(([lng, lat]) => zoom0(lat, lng));
        let drawn = { zoom: map.getZoom(), corner: L.point(0, 0) };

        const draw = () => {
            const view = map.getSize();
            if (view.x === 0 || view.y === 0) return;
            const zoom = map.getZoom();
            const scale = 2 ** zoom;
            const edge = view.multiplyBy(VIEW_PADDING).round();
            const size = view.add(edge.multiplyBy(2));
            const at = map
                .containerPointToLayerPoint(edge.multiplyBy(-1))
                .round();
            const corner = at.add(map.getPixelOrigin());
            const toCanvas = (point: L.Point) =>
                point.multiplyBy(scale).subtract(corner);
            drawn = { zoom, corner };

            [canvas.width, canvas.height] = [size.x, size.y];
            L.DomUtil.setTransform(canvas, at, 1);
            const metersPerPx =
                (EQUATOR_M * Math.cos((map.getCenter().lat * Math.PI) / 180)) /
                (256 * scale);
            const spread = Math.max(MIN_SPREAD_PX, SPREAD_M / metersPerPx);
            const margin = spread * FADE[1];
            const spots = placed.flatMap(({ at, level }) => {
                const { x, y } = toCanvas(at);
                const near =
                    x > -margin &&
                    y > -margin &&
                    x < size.x + margin &&
                    y < size.y + margin;
                return near ? [{ x, y, level }] : [];
            });
            if (ring) {
                ctx.beginPath();
                for (const point of ring) {
                    const { x, y } = toCanvas(point);
                    ctx.lineTo(x, y);
                }
                ctx.clip("evenodd");
            }
            const { small, width, height } = heatImage(spots, size, spread);
            ctx.drawImage(small, 0, 0, width, height);
        };
        const follow = () => {
            const scale = map.getZoomScale(map.getZoom(), drawn.zoom);
            L.DomUtil.setTransform(
                canvas,
                drawn.corner.multiplyBy(scale).subtract(map.getPixelOrigin()),
                scale,
            );
        };

        draw();
        map.on("zoom move", follow);
        map.on("moveend", draw);
        return () => {
            map.off("zoom move", follow);
            map.off("moveend", draw);
            canvas.remove();
        };
    }, [map, stops, boundary]);
    return null;
}
