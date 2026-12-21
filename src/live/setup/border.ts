import { type Point, type Ring, ringProblem } from "@/live/board";

export type EditorMode = "edit" | "draw";

/** An open list of corners: the closing point is added only by `closeRing`. */
export type Corners = readonly Point[];

export interface Editor {
    mode: EditorMode;
    corners: Corners;
    history: Corners[];
    selected: number | null;
    /** Corners before the drag in progress, so an invalid drop can be undone. */
    dragFrom: Corners | null;
    note: Note | null;
}

export type Note =
    | "crossing"
    | "closingCrosses"
    | "movedBack"
    | "removeCrosses"
    | "tooFew"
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

export function roundPoint([lng, lat]: Point): Point {
    return [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}

export function openRing(ring: Ring): Point[] {
    return ring.slice(0, -1).map(([lng, lat]) => [lng, lat]);
}

export function closeRing(corners: Corners): Ring {
    return [...corners, corners[0]].map(([lng, lat]) => [lng, lat]);
}

/** The corners form a border that `setupSchema` accepts. */
export function isClosable(corners: Corners): boolean {
    return corners.length >= 3 && ringProblem(closeRing(corners)) === null;
}

function cross(o: Point, a: Point, b: Point): number {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function between(p: Point, a: Point, b: Point): boolean {
    return (
        Math.min(a[0], b[0]) <= p[0] &&
        p[0] <= Math.max(a[0], b[0]) &&
        Math.min(a[1], b[1]) <= p[1] &&
        p[1] <= Math.max(a[1], b[1])
    );
}

function touches(a: Point, b: Point, c: Point, d: Point): boolean {
    const [d1, d2, d3, d4] = [
        Math.sign(cross(c, d, a)),
        Math.sign(cross(c, d, b)),
        Math.sign(cross(a, b, c)),
        Math.sign(cross(a, b, d)),
    ];
    if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    return (
        (d1 === 0 && between(a, c, d)) ||
        (d2 === 0 && between(b, c, d)) ||
        (d3 === 0 && between(c, a, b)) ||
        (d4 === 0 && between(d, a, b))
    );
}

/** Whether a new last corner keeps the open path from touching itself. */
export function canAppend(corners: Corners, at: Point): Note | null {
    if (corners.some(([lng, lat]) => lng === at[0] && lat === at[1]))
        return "duplicate";
    const n = corners.length;
    if (n < 2) return null;
    const last = corners[n - 1];
    const before = corners[n - 2];
    if (
        cross(before, last, at) === 0 &&
        (last[0] - before[0]) * (at[0] - last[0]) +
            (last[1] - before[1]) * (at[1] - last[1]) <
            0
    ) {
        return "crossing";
    }
    for (let i = 0; i < n - 2; i++) {
        if (touches(corners[i], corners[i + 1], last, at)) return "crossing";
    }
    return null;
}

export function startEditor(mode: EditorMode, ring: Ring): Editor {
    return {
        mode,
        corners: mode === "edit" ? openRing(ring) : [],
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

function replaceAt(corners: Corners, index: number, to: Point): Point[] {
    return corners.map((corner, i) => (i === index ? roundPoint(to) : corner));
}

export function editorReducer(editor: Editor, action: EditorAction): Editor {
    const { corners } = editor;
    switch (action.type) {
        case "select":
            return { ...editor, selected: action.index, note: null };
        case "drag":
            return {
                ...editor,
                corners: replaceAt(corners, action.index, action.to),
                dragFrom: editor.dragFrom ?? corners,
                selected: action.index,
                note: null,
            };
        case "drop": {
            if (!editor.dragFrom) return editor;
            if (!isClosable(corners)) {
                return {
                    ...editor,
                    corners: editor.dragFrom,
                    dragFrom: null,
                    note: "movedBack",
                };
            }
            return commit(
                { ...editor, corners: editor.dragFrom },
                corners,
                editor.selected,
            );
        }
        case "move": {
            const next = replaceAt(corners, action.index, action.to);
            return isClosable(next)
                ? commit(editor, next, action.index)
                : { ...editor, note: "crossing" };
        }
        case "insert": {
            const a = corners[action.after];
            const b = corners[(action.after + 1) % corners.length];
            const mid = roundPoint([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
            const next = [...corners];
            next.splice(action.after + 1, 0, mid);
            return isClosable(next)
                ? commit(editor, next, action.after + 1)
                : { ...editor, note: "crossing" };
        }
        case "remove": {
            if (corners.length <= 3) return { ...editor, note: "tooFew" };
            const next = corners.filter((_, i) => i !== action.index);
            return isClosable(next)
                ? commit(editor, next, null)
                : { ...editor, note: "removeCrosses" };
        }
        case "append": {
            const at = roundPoint(action.at);
            const note = canAppend(corners, at);
            return note
                ? { ...editor, note }
                : commit(editor, [...corners, at], null);
        }
        case "reset":
            return commit(editor, openRing(action.ring), null);
        case "undo": {
            const previous = editor.history.at(-1);
            if (!previous) return editor;
            return {
                ...editor,
                corners: previous,
                history: editor.history.slice(0, -1),
                selected: null,
                note: null,
            };
        }
    }
}

/** The ring to save when the organizer finishes, or the reason it cannot close. */
export function finishRing(editor: Editor): Ring | Note {
    if (editor.corners.length < 3) return "tooFew";
    return isClosable(editor.corners)
        ? closeRing(editor.corners)
        : "closingCrosses";
}
