import * as L from "leaflet";
import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMap } from "react-leaflet";

import { apart, type Box, LABEL_SPACE, MAP_CONTROLS } from "@/live/map-room";
import { StartStar } from "@/live/StartStar";

interface Point {
    lat: number;
    lng: number;
}

export interface StartPin extends Point {
    name: string;
    trial?: boolean;
}

const PANE = "live-start";
const MARK_REACH = 13;
const STAR_SIDES = ["top", "right", "left", "bottom"];
const LABEL_SIDES = ["right", "left", "top", "bottom"];

const OBSTACLES = `${MAP_CONTROLS}, .map-legend`;
const CLUE_LABELS = ".leaflet-tooltip.map-label:not(.map-label--hidden)";

function within(box: Box, view: Box): boolean {
    return (
        box.left >= view.left + LABEL_SPACE &&
        box.top >= view.top + LABEL_SPACE &&
        box.right <= view.right - LABEL_SPACE &&
        box.bottom <= view.bottom - LABEL_SPACE
    );
}

export function StartMarker({
    start,
    marks,
    stops,
    root,
    missingStreets,
}: {
    start: StartPin;
    marks: readonly (Point & { label?: string })[];
    stops: readonly Point[];
    root: RefObject<HTMLDivElement | null>;
    missingStreets: boolean;
}) {
    const map = useMap();
    const [pin] = useState(() => {
        const element = document.createElement("div");
        element.className = "start-pin";
        return element;
    });
    const star = useRef<HTMLSpanElement>(null);
    const label = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (!map.getPane(PANE)) map.createPane(PANE).style.zIndex = "590";
        const marker = L.marker(start, {
            icon: L.divIcon({ className: "", html: pin, iconSize: [0, 0] }),
            pane: PANE,
            interactive: false,
            keyboard: false,
        }).addTo(map);
        return () => {
            marker.remove();
        };
    }, [map, pin, start]);

    useEffect(() => {
        const labelled = !marks.some((mark) => mark.label === "Start");

        const arrange = () => {
            const view = map.getContainer().getBoundingClientRect();
            const around = (point: Point, reach: number): Box => {
                const { x, y } = map.latLngToContainerPoint(point);
                return {
                    left: view.left + x - reach,
                    top: view.top + y - reach,
                    right: view.left + x + reach,
                    bottom: view.top + y + reach,
                };
            };
            const controls = [
                ...(root.current?.parentElement?.querySelectorAll(OBSTACLES) ??
                    []),
            ]
                .map((control) => control.getBoundingClientRect())
                .filter((box) => box.width > 0);
            const clueLabels = () =>
                [...(root.current?.querySelectorAll(CLUE_LABELS) ?? [])].map(
                    (tip) => tip.getBoundingClientRect(),
                );
            const stopBoxes = stops.map((stop) => around(stop, 0));
            const options = (
                part: "star" | "label",
                sides: string[],
                taken: Box[],
            ) =>
                sides.flatMap((side) => {
                    pin.dataset[part] = side;
                    const box = (
                        part === "star" ? star : label
                    ).current?.getBoundingClientRect();
                    if (
                        !box ||
                        !within(box, view) ||
                        !taken.every((other) => apart(box, other))
                    )
                        return [];
                    map.fire("startplaced");
                    return {
                        side,
                        clues: clueLabels().length,
                        hides: stopBoxes.filter((stop) => !apart(box, stop))
                            .length,
                    };
                });
            const best = (found: ReturnType<typeof options>) =>
                found.sort((a, b) => b.clues - a.clues || a.hides - b.hides)[0]
                    ?.side;

            const taken = marks.map((mark) => around(mark, MARK_REACH));
            pin.dataset.label = "none";
            pin.dataset.star =
                best(options("star", STAR_SIDES, [...taken, ...controls])) ??
                best(options("star", STAR_SIDES, taken)) ??
                "top";
            map.fire("startplaced");
            pin.dataset.label =
                (labelled &&
                    best(
                        options("label", LABEL_SIDES, [
                            ...taken,
                            ...controls,
                            ...clueLabels(),
                            around(start, MARK_REACH),
                        ]),
                    )) ||
                "none";
        };

        arrange();
        map.on("moveend resize", arrange);
        return () => {
            map.off("moveend resize", arrange);
        };
    }, [map, pin, start, marks, stops, root, missingStreets]);

    return createPortal(
        <>
            <span
                ref={star}
                className="start-pin__star"
                data-trial={start.trial ? "" : undefined}
                role="img"
                aria-label={`${start.trial ? "Trial start" : "Start"}: ${start.name}`}
            >
                <StartStar />
            </span>
            <span
                ref={label}
                className="start-pin__label map-label"
                data-trial={start.trial ? "" : undefined}
                aria-hidden="true"
            >
                Start
            </span>
        </>,
        pin,
    );
}
