import { useEffect, useRef } from "react";

/** `below` is the layer whose history entry sits right under this one's. */
type Layer = { id: number; close: () => void; below?: Layer };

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
        const layer: Layer = {
            id: ++nextId,
            close: () => latest.current(),
            below: layers.find(({ id }) => id === history.state?.liveLayer),
        };
        layers.push(layer);
        history.pushState({ ...history.state, liveLayer: layer.id }, "");
        return () => {
            const index = layers.indexOf(layer);
            if (index === -1) return;
            layers.splice(index, 1);
            if (history.state?.liveLayer !== layer.id) return;
            // Layers that closed under this one left their entries for it.
            let steps = 1;
            let { below } = layer;
            while (below && !layers.includes(below)) {
                steps++;
                below = below.below;
            }
            ownBacks++;
            history.go(-steps);
        };
    }, [open]);
}
