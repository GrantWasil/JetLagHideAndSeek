export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export const LABEL_SPACE = 4;
export const MAP_CONTROLS =
    ".map-tools, .map-badge, .map-retry, .leaflet-control";

export function apart(a: Box, b: Box): boolean {
    return (
        a.right + LABEL_SPACE <= b.left ||
        b.right + LABEL_SPACE <= a.left ||
        a.bottom + LABEL_SPACE <= b.top ||
        b.bottom + LABEL_SPACE <= a.top
    );
}
