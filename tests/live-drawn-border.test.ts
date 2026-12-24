import { describe, expect, it } from "vitest";

import { type Point, SMALL_BOUNDARY } from "@/live/board";
import {
    borderFromRing,
    editorReducer,
    finishEdit,
    startEditor,
} from "@/live/setup/border";

const points: Point[] = [
    [-105.05, 39.72],
    [-105, 39.73],
    [-105, 39.78],
    [-105.05, 39.78],
];
const corners = points.map((at) => ({ at, roads: [] }));
const preset = borderFromRing(SMALL_BOUNDARY);
const drawn = () =>
    editorReducer(startEditor("draw", preset), {
        type: "outline",
        corners,
    });

describe("drawing a game border", () => {
    it("makes a stroke editable and undoes just the last move, then the whole stroke", () => {
        const draft = drawn();
        expect(draft.tool).toBe("adjust");
        expect(finishEdit(draft)).toEqual({
            corners,
            ring: [...points, points[0]],
        });
        const moved = editorReducer(draft, {
            type: "move",
            index: 2,
            to: [-104.99, 39.77],
        });
        expect(finishEdit(moved)).not.toEqual(finishEdit(draft));
        const back = editorReducer(moved, { type: "undo" });
        expect(finishEdit(back)).toEqual(finishEdit(draft));
        const empty = editorReducer(back, { type: "undo" });
        expect(empty.tool).toBe("freehand");
        expect(finishEdit(empty)).toBe("tooFew");
    });

    it("keeps the previous border when a replacement is invalid", () => {
        const draft = drawn();
        const crossed = editorReducer(draft, {
            type: "outline",
            corners: [corners[0], corners[2], corners[1], corners[3]],
        });
        expect(crossed.note).toBe("crossing");
        expect(finishEdit(crossed)).toEqual(finishEdit(draft));
        expect(finishEdit(editorReducer(crossed, { type: "undo" }))).toBe(
            "tooFew",
        );
    });

    it("can redraw, pan and undo back to the same editable shape", () => {
        const draft = drawn();
        const clear = editorReducer(draft, { type: "redraw" });
        const moving = editorReducer(clear, { type: "tool", tool: "move" });
        expect(moving.tool).toBe("move");
        expect(finishEdit(moving)).toBe("tooFew");
        const back = editorReducer(moving, { type: "undo" });
        expect(back.tool).toBe("adjust");
        expect(finishEdit(back)).toEqual(finishEdit(draft));
    });

    it("returns to the chosen tool after undoing a tap or a circle", () => {
        const start = startEditor("draw", preset);
        const tap = editorReducer(start, { type: "append", at: points[0] });
        expect(tap.tool).toBe("points");
        expect(editorReducer(tap, { type: "undo" }).tool).toBe("freehand");
        const radius = editorReducer(start, { type: "tool", tool: "radius" });
        const circle = editorReducer(radius, { type: "outline", corners });
        expect(editorReducer(circle, { type: "undo" }).tool).toBe("radius");
    });

    it("lets the player switch road modes again after undoing a corner edit", () => {
        const stroke = {
            points,
            zoom: 12,
            kind: "freehand",
            applied: "roads",
        } as const;
        const initial = editorReducer(startEditor("draw", preset), {
            type: "outline",
            corners,
            stroke,
        });
        const changed = editorReducer(initial, { type: "remove", index: 1 });
        expect(changed.stroke).toBeUndefined();
        const back = editorReducer(changed, { type: "undo" });
        expect(back.stroke).toBe(stroke);
        const manual = editorReducer(back, {
            type: "resnap",
            corners,
            stroke: { ...stroke, applied: "manual" },
        });
        expect(editorReducer(manual, { type: "undo" }).tool).toBe("freehand");
    });
});
