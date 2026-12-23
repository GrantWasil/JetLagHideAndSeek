import { MAX_RING_POINTS, type Point, type Ring } from "@/live/board";
import {
    type Corner,
    legBetween,
    type Magnet,
    middleOf,
    placeCorner,
    stepCorner,
} from "@/live/setup/corner";
import { project, type RoadMode } from "@/live/setup/roads";

const TOUCH_METERS = 0.5;
const TOUCH_DEGREES = 1e-5;

export type EditorMode = "edit" | "draw";
export type DrawTool = "freehand" | "radius" | "points" | "move";

export type Corners = readonly Corner[];

export interface Stroke {
    points: Point[];
    zoom: number;
    kind: "freehand" | "radius";
    applied: RoadMode | "manual" | null;
}

interface Outline {
    tool: DrawTool | "adjust";
    corners: Corners;
    stroke?: Stroke;
}

export interface Editor extends Outline {
    mode: EditorMode;
    history: Outline[];
    selected: number | null;
    dragFrom: Corners | null;
    note: Note | null;
}

export type Note =
    | "crossing"
    | "closingCrosses"
    | "movedBack"
    | "removeCrosses"
    | "tooFew"
    | "tooMany"
    | "resize"
    | "smallStroke"
    | "crossedStroke"
    | "duplicate";

export type EditorAction =
    | { type: "tool"; tool: DrawTool }
    | { type: "outline"; corners: Corners; stroke?: Stroke }
    | { type: "resnap"; corners: Corners; stroke: Stroke }
    | { type: "redraw" }
    | { type: "problem"; note: Note }
    | { type: "select"; index: number | null }
    | { type: "drag"; index: number; to: Point }
    | { type: "drop" }
    | { type: "move"; index: number; to: Point }
    | { type: "insert"; after: number }
    | { type: "remove"; index: number }
    | { type: "append"; at: Point }
    | { type: "reset"; ring: Ring }
    | { type: "undo" };

export interface Trace {
    legs: Point[][];
    ring: Ring;
    problem: "tooFew" | "tooMany" | "crossing" | null;
}

export function closeRing(points: readonly Point[]): Ring {
    return [...points, points[0]].map(([lng, lat]) => [lng, lat]);
}

function samePoint(a: Point, b: Point): boolean {
    return a[0] === b[0] && a[1] === b[1];
}

function cross(o: Point, a: Point, b: Point): number {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function edgesCross(a: Point, b: Point, c: Point, d: Point): boolean {
    return (
        cross(c, d, a) * cross(c, d, b) < 0 &&
        cross(a, b, c) * cross(a, b, d) < 0
    );
}

function onEdge(p: Point, a: Point, b: Point): boolean {
    return (
        p[0] >= Math.min(a[0], b[0]) - TOUCH_DEGREES &&
        p[0] <= Math.max(a[0], b[0]) + TOUCH_DEGREES &&
        p[1] >= Math.min(a[1], b[1]) - TOUCH_DEGREES &&
        p[1] <= Math.max(a[1], b[1]) + TOUCH_DEGREES &&
        project(p, a, b).meters < TOUCH_METERS
    );
}

function meetsItself(line: readonly Point[]): boolean {
    const edges = line.length - 1;
    const count = samePoint(line[0], line[edges]) ? edges : edges + 1;
    for (let i = 0; i < edges; i++) {
        const [a, b] = [line[i], line[i + 1]];
        for (let k = 0; k < count; k++) {
            if (k === i || k === (i + 1) % count) continue;
            if (onEdge(line[k], a, b)) return true;
            if (k > i && k < edges && edgesCross(a, b, line[k], line[k + 1]))
                return true;
        }
    }
    return false;
}

const traces = new WeakMap<Corners, Trace>();

export function traceBorder(corners: Corners): Trace {
    let trace = traces.get(corners);
    if (!trace) {
        const legs = corners.map((corner, i) =>
            legBetween(corner, corners[(i + 1) % corners.length]),
        );
        const ring = legs.length
            ? closeRing(legs.flatMap((leg) => leg.slice(0, -1)))
            : [];
        const problem =
            corners.length < 3
                ? "tooFew"
                : ring.length > MAX_RING_POINTS
                  ? "tooMany"
                  : meetsItself(ring)
                    ? "crossing"
                    : null;
        trace = { legs, ring, problem };
        traces.set(corners, trace);
    }
    return trace;
}

function appendProblem(corners: Corners): Note | null {
    const added = corners[corners.length - 1].at;
    if (corners.slice(0, -1).some(({ at }) => samePoint(at, added)))
        return "duplicate";
    const { legs } = traceBorder(corners);
    const line = [
        ...legs.slice(0, -1).flatMap((leg) => leg.slice(0, -1)),
        added,
    ];
    if (line.length >= MAX_RING_POINTS) return "tooMany";
    return meetsItself(line) ? "crossing" : null;
}

export interface EditableBorder {
    readonly ring: Ring;
    readonly corners: Corners;
}

export function borderFromRing(ring: Ring): EditableBorder {
    return { ring, corners: cornersOf(ring) };
}

function cornersOf(ring: Ring): Corners {
    return ring.slice(0, -1).map(([lng, lat]) => ({
        at: [lng, lat],
        roads: [],
    }));
}

export function startEditor(mode: EditorMode, border: EditableBorder): Editor {
    return {
        mode,
        tool: mode === "edit" ? "adjust" : "freehand",
        corners: mode === "edit" ? border.corners : [],
        history: [],
        selected: null,
        dragFrom: null,
        note: null,
    };
}

function commit(
    editor: Editor,
    corners: Corners,
    selected: number | null,
    tool = editor.tool,
): Editor {
    const previous = {
        corners: editor.corners,
        tool: editor.tool,
        stroke: editor.stroke,
    };
    return {
        ...editor,
        stroke: undefined,
        tool,
        corners,
        history: [...editor.history, previous],
        selected,
        dragFrom: null,
        note: null,
    };
}

function attempt(
    editor: Editor,
    corners: Corners,
    selected: number | null,
    crossing: Note,
): Editor {
    const { problem } = traceBorder(corners);
    if (!problem) return commit(editor, corners, selected);
    return { ...editor, note: problem === "crossing" ? crossing : problem };
}

function replaceAt(
    corners: Corners,
    index: number,
    place: (beside: Corner[]) => Corner,
): Corners {
    const n = corners.length;
    const beside = [corners[(index + n - 1) % n], corners[(index + 1) % n]];
    return corners.map((corner, i) => (i === index ? place(beside) : corner));
}

export function editorReducer(
    editor: Editor,
    action: EditorAction,
    magnet: Magnet | null = null,
): Editor {
    const { corners } = editor;
    switch (action.type) {
        case "tool":
            return corners.length
                ? editor
                : { ...editor, tool: action.tool, note: null };
        case "resnap":
        case "outline": {
            const { problem } = traceBorder(action.corners);
            if (problem) return { ...editor, note: problem };
            const next = commit(editor, action.corners, null, "adjust");
            return {
                ...next,
                stroke: action.stroke,
                history:
                    action.type === "resnap" ? editor.history : next.history,
            };
        }
        case "redraw":
            return commit(editor, [], null, "freehand");
        case "problem":
            return { ...editor, note: action.note };
        case "select":
            return { ...editor, selected: action.index, note: null };
        case "drag":
            return {
                ...editor,
                corners: replaceAt(corners, action.index, (beside) =>
                    placeCorner(magnet, action.to, beside),
                ),
                dragFrom: editor.dragFrom ?? corners,
                selected: action.index,
                note: null,
            };
        case "drop": {
            if (!editor.dragFrom) return editor;
            const before = { ...editor, corners: editor.dragFrom };
            return {
                ...attempt(before, corners, editor.selected, "movedBack"),
                dragFrom: null,
            };
        }
        case "move": {
            const next = replaceAt(corners, action.index, (beside) =>
                stepCorner(magnet, action.to, beside, corners[action.index].at),
            );
            return attempt(editor, next, action.index, "crossing");
        }
        case "insert": {
            const { after } = action;
            const next = [...corners];
            next.splice(
                after + 1,
                0,
                middleOf(corners[after], corners[(after + 1) % corners.length]),
            );
            return attempt(editor, next, after + 1, "crossing");
        }
        case "remove": {
            const next = corners.filter((_, i) => i !== action.index);
            return attempt(editor, next, null, "removeCrosses");
        }
        case "append": {
            const beside = corners.length ? [corners.at(-1)!, corners[0]] : [];
            const next = [...corners, placeCorner(magnet, action.at, beside)];
            const note = appendProblem(next);
            return note
                ? { ...editor, note }
                : commit(editor, next, null, "points");
        }
        case "reset":
            return commit(editor, cornersOf(action.ring), null);
        case "undo": {
            const previous = editor.history.at(-1);
            if (!previous) return editor;
            return {
                ...editor,
                ...previous,
                history: editor.history.slice(0, -1),
                selected: null,
                dragFrom: null,
                note: null,
            };
        }
    }
}

export function finishEdit(editor: Editor): EditableBorder | Note {
    const { ring, problem } = traceBorder(editor.corners);
    if (problem) return problem === "crossing" ? "closingCrosses" : problem;
    return { ring, corners: editor.corners };
}
