import "@/live/setup/draw-stroke.css";

import * as L from "leaflet";
import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";

import { type Point, ringAreaSqMi } from "@/live/board";
import { closeRing } from "@/live/setup/border";
import { formatCount } from "@/live/setup/draft";
import { guideCircle, radiusPoints } from "@/live/setup/radius";
import { INK } from "@/live/stop-tiles";

type Tool = "freehand" | "radius";

interface Press {
    pointerId: number;
    mouse: boolean;
    reach: number;
    since: number;
    from: L.Point;
    start: Point;
    stroke: Stroke | null;
}

interface Stroke {
    points: Point[];
    last: L.Point;
}

const TAP_MS = 600;
const MOUSE_REACH = 4;
const TOUCH_REACH = 10;
const SAMPLE_GAP = 3;
const METERS_PER_MILE = 1609.344;

const tenths = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
});

const toLatLng = ([lng, lat]: Point): L.LatLngTuple => [lat, lng];
const screenPoint = (event: PointerEvent) =>
    L.point(event.clientX, event.clientY);

/** A press can end after this layer is gone, and its click would reach the map. */
function muteNextClick(container: HTMLElement) {
    const armed = new AbortController();
    const options = { capture: true, once: true, signal: armed.signal };
    container.addEventListener(
        "click",
        (event) => event.stopPropagation(),
        options,
    );
    window.addEventListener("pointerdown", () => armed.abort(), options);
}

export function DrawStroke({
    tool,
    target,
    onStroke,
    onPoint,
}: {
    tool: Tool;
    target: number;
    onStroke: (points: Point[], zoom: number) => void;
    onPoint: (at: Point) => void;
}) {
    const map = useMap();
    const readout = useRef<HTMLParagraphElement>(null);
    const latest = useRef({ target, onStroke, onPoint });
    latest.current = { target, onStroke, onPoint };

    useEffect(() => {
        const container = map.getContainer();
        const label = readout.current!;
        const [size, across, guide] = label.children;
        const outline = L.polyline([], {
            color: INK,
            weight: 3,
            fill: true,
            fillOpacity: 0.08,
            interactive: false,
            noClip: true,
        });
        const dashes = L.polyline([], {
            color: INK,
            weight: 2,
            dashArray: "6 6",
            interactive: false,
        });
        const casing = L.polyline([], {
            color: "#fff",
            weight: 7,
            interactive: false,
            noClip: true,
        });
        const guideCasing = L.polyline([], {
            color: "#fff",
            weight: 5,
            dashArray: "6 6",
            interactive: false,
        });
        const drawing = L.layerGroup([casing, guideCasing, outline, dashes]);
        let press: Press | null = null;

        const pointAt = (event: PointerEvent): Point => {
            const { lng, lat } = map.mouseEventToLatLng(event);
            return [lng, lat];
        };

        const show = (points: Point[], miles?: number) => {
            const { target } = latest.current;
            const area = ringAreaSqMi(closeRing(points));
            const most = `${formatCount(target)} sq mi`;
            const over = area > target;
            size.textContent = `About ${tenths.format(area)} sq mi`;
            across.textContent =
                miles === undefined ? "" : `${tenths.format(miles)} mi radius`;
            guide.textContent = over
                ? `Over the ${most} guide`
                : `Guide up to ${most}`;
            guide.classList.toggle("is-over", over);
            label.hidden = false;
        };

        const follow = (stroke: Stroke, start: Point, event: PointerEvent) => {
            const at = pointAt(event);
            stroke.last = screenPoint(event);
            if (tool === "freehand") {
                stroke.points.push(at);
                show(stroke.points);
            } else {
                const miles =
                    map.distance(toLatLng(start), toLatLng(at)) /
                    METERS_PER_MILE;
                stroke.points = radiusPoints(start, miles);
                show(stroke.points, miles);
            }
            const path = (
                tool === "radius" ? closeRing(stroke.points) : stroke.points
            ).map(toLatLng);
            const guide = [start, at].map(toLatLng);
            casing.setLatLngs(path);
            outline.setLatLngs(path);
            guideCasing.setLatLngs(guide);
            dashes.setLatLngs(guide);
        };

        const end = () => {
            if (!press) return;
            const { pointerId } = press;
            press = null;
            drawing.remove();
            label.hidden = true;
            if (container.hasPointerCapture(pointerId))
                container.releasePointerCapture(pointerId);
        };

        const down = (event: PointerEvent) => {
            const pressed = event.target as Element;
            const onMap =
                container.contains(pressed) &&
                !pressed.closest(".leaflet-control");
            if (onMap) muteNextClick(container);
            if (press) return end();
            const draws =
                onMap &&
                event.isPrimary &&
                event.button === 0 &&
                !event.shiftKey;
            if (!draws) return;
            const mouse = event.pointerType === "mouse";
            press = {
                pointerId: event.pointerId,
                mouse,
                reach: mouse ? MOUSE_REACH : TOUCH_REACH,
                since: event.timeStamp,
                from: screenPoint(event),
                start: pointAt(event),
                stroke: null,
            };
            container.setPointerCapture(event.pointerId);
        };

        const move = (event: PointerEvent) => {
            if (event.pointerId !== press?.pointerId) return;
            const { from, start, reach } = press;
            const at = screenPoint(event);
            if (!press.stroke) {
                if (at.distanceTo(from) < reach) return;
                press.stroke = { points: [start], last: from };
                drawing.addTo(map);
            }
            if (at.distanceTo(press.stroke.last) >= SAMPLE_GAP)
                follow(press.stroke, start, event);
        };

        const up = (event: PointerEvent) => {
            if (event.pointerId !== press?.pointerId) return;
            move(event);
            const { stroke, start, since, from, reach } = press;
            end();
            const { target, onStroke, onPoint } = latest.current;
            if (stroke) {
                const backAtCenter =
                    tool === "radius" &&
                    screenPoint(event).distanceTo(from) < reach;
                if (!backAtCenter) onStroke(stroke.points, map.getZoom());
                return;
            }
            if (event.timeStamp - since > TAP_MS) return;
            if (tool === "freehand") onPoint(start);
            else onStroke(guideCircle(start, target), map.getZoom());
        };

        const drop = (event: PointerEvent) => {
            if (event.pointerId === press?.pointerId) end();
        };

        /** Holding a finger still opens a menu on Android before the drag. */
        const menu = (event: MouseEvent) => {
            if (press?.mouse) end();
            else if (press) event.preventDefault();
        };

        /** Without this, Chrome locks the finger's moves and a pinch can't take them. */
        const hold = (event: TouchEvent) => {
            if (press) event.preventDefault();
        };

        const listeners = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        window.addEventListener("pointerdown", down, options);
        window.addEventListener("blur", end, { signal: listeners.signal });
        container.addEventListener("pointermove", move, options);
        container.addEventListener("pointerup", up, options);
        container.addEventListener("pointercancel", drop, options);
        container.addEventListener("lostpointercapture", drop, options);
        container.addEventListener("contextmenu", menu, options);
        container.addEventListener("touchmove", hold, {
            ...options,
            passive: false,
        });
        container.addEventListener(
            "dblclick",
            (event) => event.stopPropagation(),
            options,
        );

        const pans = map.dragging.enabled();
        map.dragging.disable();
        container.classList.add("is-drawing");
        return () => {
            listeners.abort();
            end();
            container.classList.remove("is-drawing");
            if (pans) map.dragging.enable();
        };
    }, [map, tool]);

    return (
        <p ref={readout} className="stroke-readout" aria-hidden="true" hidden>
            <strong />
            <span />
            <span />
        </p>
    );
}
