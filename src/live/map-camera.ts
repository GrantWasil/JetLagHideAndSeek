import * as L from "leaflet";

import { type Box, MAP_CONTROLS } from "@/live/map-room";

const FIT_EDGE = 12;
const FIT_GAP = 8;
const FOCUS_ZOOM = 15;
const MAP_COVERS = `${MAP_CONTROLS}, .map-legend`;
const SIDES = ["top", "bottom", "right", "left"] as const;

export interface PlaceRequest {
    lat: number;
    lng: number;
    onlyIfOffscreen?: boolean;
}

export type FocusRequest = PlaceRequest | { wholeBorder: true };

interface View {
    center: L.LatLngLiteral;
    zoom: number;
    fits?: L.LatLngBounds;
}

function fitMap(map: L.Map, bounds: L.LatLngBounds, gap: number) {
    map.invalidateSize();
    const { x: width, y: height } = map.getSize();
    if (width === 0 || height === 0) return;
    const frame = map.getContainer().getBoundingClientRect();
    const edge = Math.min(FIT_EDGE, width / 4, height / 4);
    let inset: Box = { left: edge, top: edge, right: edge, bottom: edge };
    const covers = map
        .getContainer()
        .closest(".game-map")
        ?.parentElement?.querySelectorAll(MAP_COVERS);
    for (const cover of covers ?? []) {
        const box = cover.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const strip: Box = {
            left: box.right - frame.left + gap,
            top: box.bottom - frame.top + gap,
            right: frame.right - box.left + gap,
            bottom: frame.bottom - box.top + gap,
        };
        const share: Box = {
            left: strip.left / width,
            top: strip.top / height,
            right: strip.right / width,
            bottom: strip.bottom / height,
        };
        const side = SIDES.reduce((a, b) => (share[b] < share[a] ? b : a));
        const next = { ...inset, [side]: Math.max(inset[side], strip[side]) };
        const leavesRoom =
            width - next.left - next.right > width / 3 &&
            height - next.top - next.bottom > height / 3;
        if (leavesRoom) inset = next;
    }
    map.fitBounds(bounds, {
        paddingTopLeft: [inset.left, inset.top],
        paddingBottomRight: [inset.right, inset.bottom],
        animate: false,
    });
}

export class MapCamera {
    private shown?: View;
    private back?: View & { size: L.Point };
    private moving = false;

    constructor(private readonly map: L.Map) {}

    onMoveStart() {
        if (this.moving) return;
        this.shown = undefined;
        this.back = undefined;
    }

    showWhole(border: L.LatLngBounds, editingBorder: boolean) {
        this.endGesture();
        this.back = undefined;
        this.fit(border, editingBorder);
    }

    openLine() {
        this.back ??= {
            ...(this.shown ?? this.view()),
            size: this.map.getSize(),
        };
    }

    fitLine(extent: L.LatLngBounds) {
        if (this.back) this.fit(extent);
    }

    closeLine() {
        const { back } = this;
        this.back = undefined;
        if (!back) return;
        const { size, ...view } = back;
        this.map.invalidateSize();
        if (view.fits && !this.map.getSize().equals(size)) this.fit(view.fits);
        else this.show(view);
    }

    focus({ lat, lng, onlyIfOffscreen }: PlaceRequest) {
        const center = { lat, lng };
        if (onlyIfOffscreen) {
            const size = this.map.getSize();
            this.map.invalidateSize();
            if (this.shown?.fits && !this.map.getSize().equals(size))
                this.fit(this.shown.fits);
            if (!this.map.getBounds().contains(center))
                this.show({ center, zoom: this.map.getZoom() });
            return;
        }
        const zoom = Math.max(this.map.getZoom(), FOCUS_ZOOM);
        const still = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        if (still) return this.show({ center, zoom });
        this.shown = { center, zoom };
        this.move(() => this.map.flyTo(center, zoom, { duration: 0.5 }));
    }

    resize(editingBorder: boolean) {
        const width = this.map.getSize().x;
        this.map.invalidateSize();
        const turned = this.map.getSize().x !== width;
        if (this.shown?.fits && (turned || !editingBorder))
            this.fit(this.shown.fits, editingBorder);
    }

    /** Leaflet would put a held pinch or drag back over the next view. */
    private endGesture() {
        const { inertia } = this.map.options;
        this.map.options.inertia = false;
        for (const type of ["touchcancel", "mouseup"])
            document.dispatchEvent(new Event(type));
        this.map.options.inertia = inertia;
    }

    private view(): View {
        return { center: this.map.getCenter(), zoom: this.map.getZoom() };
    }

    private fit(bounds: L.LatLngBounds, editingBorder = false) {
        const gap = editingBorder ? FIT_EDGE : FIT_GAP;
        this.move(() => fitMap(this.map, bounds, gap));
        this.shown = { ...this.view(), fits: bounds };
    }

    private show(view: View) {
        this.shown = view;
        this.move(() =>
            this.map.setView(view.center, view.zoom, { animate: false }),
        );
    }

    private move(run: () => void) {
        this.moving = true;
        run();
        this.moving = false;
    }
}
