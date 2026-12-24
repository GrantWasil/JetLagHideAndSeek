import * as L from "leaflet";
import { useEffect, useState } from "react";
import { useMap } from "react-leaflet";

import { mapPane } from "@/live/map-panes";
import { INK } from "@/live/stop-tiles";

const PANE = "live-shade";
const INSIDE = "rgb(17 40 63 / 0.07)";
const OUTSIDE = {
    editing: "rgb(17 40 63 / 0.33)",
    preview: "rgb(17 40 63 / 0.66)",
    playing: INK,
};
/** Leaflet can report the map up to 1px short after a resize. */
const BLEED = 2;

/**
 * Repaints on every move because Leaflet's own renderers wait for a gesture to
 * end, which would let hidden streets slide into view.
 */
export function BorderShade({
    ring,
    mode,
}: {
    ring: readonly L.LatLngTuple[];
    mode: keyof typeof OUTSIDE;
}) {
    const map = useMap();
    const [canvas] = useState(() => document.createElement("canvas"));

    useEffect(() => {
        const pane = mapPane(map, PANE);
        pane.style.pointerEvents = "none";
        pane.append(canvas);
        return () => canvas.remove();
    }, [map, canvas]);

    useEffect(() => {
        const paint = () => {
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            const { x, y } = map.getSize();
            const [width, height] = [x + BLEED * 2, y + BLEED * 2];
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            const corner = map.containerPointToLayerPoint([-BLEED, -BLEED]);
            L.DomUtil.setPosition(canvas, corner);

            const area = new Path2D();
            for (const point of ring) {
                const at = map.latLngToLayerPoint(point).subtract(corner);
                area.lineTo(at.x, at.y);
            }
            area.closePath();
            const around = new Path2D(area);
            around.rect(0, 0, width, height);

            ctx.clearRect(0, 0, width, height);
            if (mode !== "editing") {
                ctx.fillStyle = INSIDE;
                ctx.fill(area);
            }
            ctx.fillStyle = OUTSIDE[mode];
            ctx.fill(around, "evenodd");
        };
        paint();
        map.on("move", paint);
        return () => {
            map.off("move", paint);
        };
    }, [map, canvas, ring, mode]);

    return null;
}
