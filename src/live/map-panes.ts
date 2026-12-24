import type * as L from "leaflet";

export const MAP_PANES = {
    "live-shade": 300,
    "live-heat": 350,
    "live-service-lines": 390,
    "live-service-focus": 395,
    "live-service-stops": 450,
    "live-stops": 450,
    "live-line": 460,
    "live-line-stops": 470,
} as const;

export function mapPane(map: L.Map, name: keyof typeof MAP_PANES) {
    const pane = map.getPane(name) ?? map.createPane(name);
    pane.style.zIndex = String(MAP_PANES[name]);
    return pane;
}
