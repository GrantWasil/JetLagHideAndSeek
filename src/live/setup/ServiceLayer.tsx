import * as L from "leaflet";
import { useEffect, useMemo, useRef } from "react";
import { useMap } from "react-leaflet";

import type { Ring } from "@/live/board";
import type { TransitLine } from "@/live/lines";
import type { LineService, ReachSample } from "@/live/setup/service";
import {
    countReached,
    frequencyBand,
    insideBorder,
    leastFrequentByStop,
    reachBand,
} from "@/live/setup/service-map";
import { INK } from "@/live/stop-tiles";
import type { TransitStop } from "@/live/transit";

/** The game border is at 400 and the start star at 590. */
const PANES = {
    "live-service-lines": 390,
    "live-service-focus": 395,
    "live-service-stops": 450,
};
const MUTED = "0.25";
const LINE_WEIGHT = 4;
const TAP_REACH = 18;
/** Leaflet's own limit where a browser counts each tap as a first click. */
const DOUBLE_TAP_MS = 200;

type Dot = { lat: number; lng: number; color: string };

function canvasIn(map: L.Map, name: keyof typeof PANES): L.Canvas {
    const pane = map.getPane(name) ?? map.createPane(name);
    pane.style.zIndex = String(PANES[name]);
    pane.style.pointerEvents = "none";
    return L.canvas({ pane: name, padding: 0.2 });
}

function draw(map: L.Map, renderer: L.Canvas, paths: L.Path[]): () => void {
    const group = L.layerGroup(paths).addTo(map);
    return () => {
        group.remove();
        renderer.remove();
    };
}

const dotRadius = (zoom: number) => Math.min(7, Math.max(3.5, zoom - 6.5));

function useDots(dots: readonly Dot[]) {
    const map = useMap();
    useEffect(() => {
        if (dots.length === 0) return;
        const renderer = canvasIn(map, "live-service-stops");
        const markers = dots.map(({ lat, lng, color }) =>
            L.circleMarker([lat, lng], {
                renderer,
                radius: dotRadius(map.getZoom()),
                color: "#ffffff",
                weight: 1.5,
                fillColor: color,
                fillOpacity: 1,
                interactive: false,
            }),
        );
        const erase = draw(map, renderer, markers);
        const resize = () => {
            const radius = dotRadius(map.getZoom());
            for (const marker of markers) marker.setRadius(radius);
        };
        map.on("zoomend", resize);
        return () => {
            map.off("zoomend", resize);
            erase();
        };
    }, [map, dots]);
}

/**
 * Colors each line inside the border by its typical gap. Earlier `lines` are
 * drawn on top, so in report order a shared street shows its best line. The
 * selected line turns ink and only its stops take a color, because its
 * branches can run less often than the line as a whole.
 */
export function FrequencyLayer({
    lines,
    shapes,
    boundary,
    selectedId,
    onSelect,
}: {
    lines: readonly LineService[];
    shapes: ReadonlyMap<string, TransitLine>;
    boundary: Ring;
    selectedId: string | null;
    onSelect: (routeId: string | null) => void;
}) {
    const map = useMap();
    const latest = useRef({ selectedId, onSelect });
    latest.current = { selectedId, onSelect };

    const drawn = useMemo(
        () =>
            lines.flatMap((line) => {
                const paths = shapes
                    .get(line.routeId)
                    ?.paths.flatMap((path) => insideBorder(path, boundary));
                return paths?.length ? [{ line, paths }] : [];
            }),
        [lines, shapes, boundary],
    );
    const dots = useMemo(() => {
        const line = lines.find(({ routeId }) => routeId === selectedId);
        if (!line) return [];
        const stops = new Map(
            shapes.get(line.routeId)?.stops.map((stop) => [stop.id, stop]),
        );
        return leastFrequentByStop(line.points).flatMap((point) => {
            const stop = stops.get(point.stopId);
            return stop ? [{ ...stop, color: frequencyBand(point).color }] : [];
        });
    }, [lines, shapes, selectedId]);

    useEffect(() => {
        const renderer = canvasIn(map, "live-service-lines");
        const style = { renderer, interactive: false };
        const casing = L.polyline(
            drawn.flatMap(({ paths }) => paths),
            { ...style, color: "#ffffff", weight: LINE_WEIGHT + 3 },
        );
        const strokes = drawn.map(({ line, paths }) =>
            L.polyline(paths, {
                ...style,
                color: frequencyBand(line).color,
                weight: LINE_WEIGHT,
            }),
        );
        const erase = draw(map, renderer, [casing, ...[...strokes].reverse()]);

        let lastTap = -Infinity;
        const tap = ({ layerPoint, originalEvent }: L.LeafletMouseEvent) => {
            const { detail, timeStamp } = originalEvent;
            const second = detail > 1 || timeStamp - lastTap <= DOUBLE_TAP_MS;
            lastTap = timeStamp;
            if (second) return;
            const { selectedId, onSelect } = latest.current;
            if (selectedId !== null) return onSelect(null);
            const gaps = strokes.map(
                (stroke) =>
                    stroke
                        .closestLayerPoint(layerPoint)
                        ?.distanceTo(layerPoint) ?? Infinity,
            );
            const nearest = Math.min(...gaps);
            if (nearest > TAP_REACH) return;
            const top = gaps.findIndex(
                (gap) => gap <= nearest + LINE_WEIGHT / 2,
            );
            onSelect(drawn[top].line.routeId);
        };
        map.on("click", tap);
        return () => {
            map.off("click", tap);
            erase();
        };
    }, [map, drawn]);

    useEffect(() => {
        const pane = map.getPane("live-service-lines");
        if (pane) pane.style.opacity = selectedId === null ? "" : MUTED;
        const selected = drawn.find(({ line }) => line.routeId === selectedId);
        if (!selected) return;
        const renderer = canvasIn(map, "live-service-focus");
        const stroke = (color: string, weight: number) =>
            L.polyline(selected.paths, {
                renderer,
                color,
                weight,
                interactive: false,
            });
        return draw(map, renderer, [stroke("#ffffff", 8), stroke(INK, 4)]);
    }, [map, drawn, selectedId]);

    useDots(dots);
    return null;
}

/** Colors each stop by how many of the sampled departures reach it. */
export function ReachLayer({
    stops,
    samples,
}: {
    stops: readonly TransitStop[];
    samples: readonly ReachSample[];
}) {
    const dots = useMemo(() => {
        if (samples.length === 0) return [];
        const reached = countReached(samples);
        return stops
            .map(({ id, lat, lng }) => ({
                lat,
                lng,
                hits: reached.get(id) ?? 0,
            }))
            .sort((a, b) => a.hits - b.hits)
            .map(({ lat, lng, hits }) => ({
                lat,
                lng,
                color: reachBand(hits, samples.length).color,
            }));
    }, [stops, samples]);
    useDots(dots);
    return null;
}
