import * as L from "leaflet";
import { useEffect, useMemo, useRef } from "react";
import { useMap } from "react-leaflet";

import type { Ring } from "@/live/board";
import type { TransitLine } from "@/live/lines";
import { type MAP_PANES, mapPane } from "@/live/map-panes";
import type { LineService } from "@/live/setup/service";
import {
    frequencyBand,
    insideBorder,
    leastFrequentByStop,
} from "@/live/setup/service-map";
import type { ReachGroup } from "@/live/setup/service-text";
import { INK, stopRadiusOnMap } from "@/live/stop-tiles";

const MUTED = "0.25";
const LINE_WEIGHT = 4;
const TAP_REACH = 18;
const RIM_WIDTH = 4;
/** Leaflet's own limit where a browser counts each tap as a first click. */
const DOUBLE_TAP_MS = 200;

type Dot = L.LatLngLiteral & { color: string; rim?: boolean };

function canvasIn(map: L.Map, name: keyof typeof MAP_PANES): L.Canvas {
    const pane = mapPane(map, name);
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

function dotRadius(map: L.Map, dot: Dot): number {
    if (dot.rim) return stopRadiusOnMap(map) + RIM_WIDTH;
    return Math.min(7, Math.max(3.5, map.getZoom() - 6.5));
}

function useDots(dots: readonly Dot[]) {
    const map = useMap();
    useEffect(() => {
        if (dots.length === 0) return;
        const renderer = canvasIn(map, "live-service-stops");
        const markers = dots.map((dot) =>
            L.circleMarker(dot, {
                renderer,
                radius: dotRadius(map, dot),
                color: "#ffffff",
                weight: 1.5,
                fillColor: dot.color,
                fillOpacity: 1,
                interactive: false,
            }),
        );
        const erase = draw(map, renderer, markers);
        const resize = () => {
            markers.forEach((marker, i) =>
                marker.setRadius(dotRadius(map, dots[i])),
            );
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
    suggestedIds,
    selectedId,
    onSelect,
}: {
    lines: readonly LineService[];
    shapes: ReadonlyMap<string, TransitLine>;
    boundary: Ring;
    suggestedIds: ReadonlySet<string>;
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
        return leastFrequentByStop(line.points)
            .flatMap((point) => {
                const stop = stops.get(point.stopId);
                if (!stop) return [];
                const rim = suggestedIds.has(stop.id);
                return [{ ...stop, color: frequencyBand(point).color, rim }];
            })
            .sort((a, b) => Number(b.rim) - Number(a.rim));
    }, [lines, shapes, suggestedIds, selectedId]);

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

export function ReachLayer({ groups }: { groups: readonly ReachGroup[] }) {
    const dots = useMemo(
        () =>
            groups
                .flatMap(({ items, color }) =>
                    items.map(({ lat, lng }) => ({ lat, lng, color })),
                )
                .reverse(),
        [groups],
    );
    useDots(dots);
    return null;
}
