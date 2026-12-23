import { useEffect, useRef } from "react";

type Layer = { id: number; open: boolean; close: () => void; below?: Layer };

let current: Layer | undefined;
let waiting: Layer[] = [];
let goingBack = false;
let nextId = 0;
let listening = false;

function onPop() {
    const left = current;
    const landed: number | undefined = history.state?.liveLayer;
    // A link opened here also fires popstate, on an entry with no state.
    if (landed === undefined) {
        current = undefined;
        if (left?.open) left.close();
        return;
    }
    goingBack = false;
    for (; current && current.id !== landed; current = current.below)
        if (current.open) waiting.unshift(current);
    if (left?.open) left.close();
    queueMicrotask(settle);
}

function settle() {
    if (goingBack) return;
    for (const layer of waiting.filter(({ open }) => open)) {
        const state = { ...history.state, liveLayer: layer.id };
        if (current && !current.open) {
            layer.below = current.below;
            history.replaceState(state, "");
        } else {
            layer.below = current;
            if (!current) history.replaceState({ ...state, liveLayer: 0 }, "");
            history.pushState(state, "");
        }
        current = layer;
    }
    waiting = [];
    let steps = 0;
    for (let at = current; at && !at.open; at = at.below) steps++;
    if (steps === 0) return;
    goingBack = true;
    history.go(-steps);
}

/** Back calls `close` while `open`, again each time if that leaves it open. */
export function useBackToClose(open: boolean, close: () => void): void {
    const latest = useRef(close);
    latest.current = close;

    useEffect(() => {
        if (!open) return;
        if (!listening) {
            window.addEventListener("popstate", onPop);
            listening = true;
        }
        const layer: Layer = {
            id: ++nextId,
            open: true,
            close: () => latest.current(),
        };
        waiting.push(layer);
        queueMicrotask(settle);
        return () => {
            layer.open = false;
            queueMicrotask(settle);
        };
    }, [open]);
}
