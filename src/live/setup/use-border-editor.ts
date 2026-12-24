import type * as L from "leaflet";
import { useCallback, useEffect, useRef, useState } from "react";

import { type Point, ringAreaSqMi, SIZE_GUIDANCE } from "@/live/board";
import {
    closeRing,
    type Editor,
    type EditorAction,
    type EditorMode,
    editorReducer,
    startEditor,
    type Stroke,
    traceBorder,
} from "@/live/setup/border";
import { fitToGuide } from "@/live/setup/border-size";
import type { Draft } from "@/live/setup/draft";
import { guideCircle } from "@/live/setup/radius";
import type { Road } from "@/live/setup/roads";
import { sketchBorder } from "@/live/setup/sketch";
import { type SnapMode, useRoads } from "@/live/setup/use-roads";

function outline(
    stroke: Stroke,
    roads: readonly Road[] | null,
    type: "outline" | "resnap",
): EditorAction {
    const { points, zoom, kind } = stroke;
    const magnet = roads ? { roads, zoom } : null;
    if (kind === "radius") {
        const circle = points.map((at) => ({ at, roads: [] }));
        const area = ringAreaSqMi(closeRing(points));
        if (area <= 0.01 || traceBorder(circle).problem)
            return { type: "problem", note: "smallStroke" };
        const corners = magnet
            ? (fitToGuide(circle, area, magnet) ?? circle)
            : circle;
        return { type, corners, stroke };
    }
    const corners = sketchBorder(points, zoom, magnet);
    if (typeof corners === "string") {
        const note =
            corners === "tooFew"
                ? "smallStroke"
                : corners === "crossing"
                  ? "crossedStroke"
                  : corners;
        return { type: "problem", note };
    }
    return { type, corners, stroke };
}

export function useBorderEditor(draft: Draft, showWhole: () => void) {
    const [editor, setEditor] = useState<Editor | null>(null);
    const [preference, setSnapTo] = useState<SnapMode>();
    const [heat, setHeat] = useState(false);
    const snapTo = preference ?? "highways";
    const roadsLoad = useRoads(snapTo, editor !== null);
    const { roads, status } = roadsLoad;
    const target = SIZE_GUIDANCE[draft.size].areaSqMi[1];
    const mapRef = useRef<L.Map | null>(null);
    const editBorder = useCallback(
        (action: EditorAction) => {
            const magnet =
                roads && mapRef.current
                    ? { roads, zoom: mapRef.current.getZoom() }
                    : null;
            setEditor(
                (current) => current && editorReducer(current, action, magnet),
            );
        },
        [roads],
    );
    const mode = editor?.mode;
    const endBorder = useCallback(() => {
        setEditor(null);
        setHeat(false);
        requestAnimationFrame(() =>
            document.getElementById(`setup-${mode}`)?.focus(),
        );
    }, [mode]);

    useEffect(() => {
        if (!mode) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                endBorder();
            } else if (event.key === "z" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                editBorder({ type: "undo" });
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [mode, editBorder, endBorder]);

    const stroke = editor?.stroke;
    const waiting = stroke && stroke.applied !== snapTo && !editor.dragFrom;
    useEffect(() => {
        if (!waiting || status !== "ready") return;
        const action = outline({ ...stroke, applied: snapTo }, roads, "resnap");
        setEditor((current) =>
            current?.stroke === stroke && !current.dragFrom
                ? editorReducer(current, action)
                : current,
        );
    }, [waiting, stroke, snapTo, roads, status]);

    function onStroke(points: Point[], zoom: number) {
        const kind = editor?.tool;
        if (kind !== "freehand" && kind !== "radius") return;
        const next = outline(
            { kind, points, zoom, applied: status === "ready" ? snapTo : null },
            roads,
            "outline",
        );
        editBorder(next);
        if (next.type === "outline") showWhole();
    }

    function onAddCenter() {
        const map = mapRef.current;
        if (!map) return;
        const { lng, lat } = map.getCenter();
        if (editor?.tool === "radius")
            onStroke(guideCircle([lng, lat], target), map.getZoom());
        else editBorder({ type: "append", at: [lng, lat] });
    }

    function onFit() {
        const map = mapRef.current;
        if (!editor || !map) return;
        const corners = fitToGuide(
            editor.corners,
            target,
            roads && { roads, zoom: map.getZoom() },
        );
        if (!corners) return editBorder({ type: "problem", note: "resize" });
        editBorder({ type: "outline", corners });
        showWhole();
    }

    return {
        editor,
        editBorder,
        endBorder,
        onStroke,
        onFit,
        onAddCenter,
        begin: (mode: EditorMode) => {
            const onRoads = draft.border.corners.some(
                (corner) => corner.roads.length > 0,
            );
            if (mode === "draw" || onRoads)
                setSnapTo((value) => value ?? "roads");
            setEditor(startEditor(mode, draft.border));
        },
        target,
        mapRef,
        snapTo,
        setSnapTo,
        roadsLoad,
        heat,
        toggleHeat: () => setHeat((current) => !current),
        waitingForRoads: Boolean(waiting && status === "loading"),
    };
}
