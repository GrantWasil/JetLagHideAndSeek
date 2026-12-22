import { MAX_RING_POINTS, type Point, type Ring } from "@/live/board";
import {
    type Corner,
    legBetween,
    type Magnet,
    middleOf,
    placeCorner,
} from "@/live/setup/corner";
import { project } from "@/live/setup/roads";

/** Rounding draws one road twice a hair apart. A line this close to itself counts as touching. */
const TOUCH_METERS = 0.5;
/** More than `TOUCH_METERS` in degrees, to skip distant points cheaply. */
const TOUCH_DEGREES = 1e-5;

export type EditorMode = "edit" | "draw";

export type Corners = readonly Corner[];

export interface Editor {
    mode: EditorMode;
    corners: Corners;
    history: Corners[];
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
    | "duplicate";

export type EditorAction =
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
    /** The line from each corner to the next, both ends included. The last leg closes the border. */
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

/** Whether a line crosses, touches or doubles back on itself. A ring ends at its first point. */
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

/** The exact line the corners draw. The map, the preview and the finished border all use it. */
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

/** The corners behind each finished ring, so that editing it again keeps its road edges. */
const finished = new WeakMap<Ring, Corners>();

export function borderPointCount(ring: Ring): number {
    return finished.get(ring)?.length ?? ring.length - 1;
}

function cornersOf(ring: Ring): Corners {
    return ring.slice(0, -1).map(([lng, lat]) => ({
        at: [lng, lat],
        roads: [],
    }));
}

export function startEditor(mode: EditorMode, ring: Ring): Editor {
    return {
        mode,
        corners: mode === "edit" ? (finished.get(ring) ?? cornersOf(ring)) : [],
        history: [],
        selected: null,
        dragFrom: null,
        note: null,
    };
}

function commit(editor: Editor, corners: Corners, selected: number | null) {
    return {
        ...editor,
        corners,
        history: [...editor.history, editor.corners],
        selected,
        dragFrom: null,
        note: null,
    };
}

/** Commits the new corners, or keeps the old ones and says why. */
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

/** New and moved points snap to the magnet's roads. Without a magnet they stay where they are put. */
export function editorReducer(
    editor: Editor,
    action: EditorAction,
    magnet: Magnet | null = null,
): Editor {
    const { corners } = editor;
    switch (action.type) {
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
                placeCorner(
                    magnet,
                    action.to,
                    beside,
                    corners[action.index].at,
                ),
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
            return note ? { ...editor, note } : commit(editor, next, null);
        }
        case "reset":
            return commit(editor, cornersOf(action.ring), null);
        case "undo": {
            const previous = editor.history.at(-1);
            if (!previous) return editor;
            return {
                ...editor,
                corners: previous,
                history: editor.history.slice(0, -1),
                selected: null,
                dragFrom: null,
                note: null,
            };
        }
    }
}

export function finishRing(editor: Editor): Ring | Note {
    const { ring, problem } = traceBorder(editor.corners);
    if (problem) return problem === "crossing" ? "closingCrosses" : problem;
    finished.set(ring, editor.corners);
    return ring;
}
