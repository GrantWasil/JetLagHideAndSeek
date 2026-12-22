import { useEffect, useRef } from "react";

type Layer = { id: number; close: () => void };

const layers: Layer[] = [];
let ownBacks = 0;
let nextId = 0;
let listening = false;

function onPop() {
    if (ownBacks > 0) {
        ownBacks--;
        return;
    }
    layers.pop()?.close();
}

export function useBackToClose(open: boolean, close: () => void): void {
    const latest = useRef(close);
    latest.current = close;

    useEffect(() => {
        if (!open) return;
        if (!listening) {
            window.addEventListener("popstate", onPop);
            listening = true;
        }
        const layer: Layer = { id: ++nextId, close: () => latest.current() };
        layers.push(layer);
        history.pushState({ ...history.state, liveLayer: layer.id }, "");
        return () => {
            const index = layers.indexOf(layer);
            if (index === -1) return;
            layers.splice(index, 1);
            if (history.state?.liveLayer === layer.id) {
                ownBacks++;
                history.back();
            }
        };
    }, [open]);
}
