import type { CSSProperties } from "react";

import { formatCount } from "@/live/setup/draft";
import type { StopService } from "@/live/setup/service";
import {
    frequencyBand,
    frequencyBands,
    leastFrequentByStop,
} from "@/live/setup/service-map";
import { formatTime, type ReachGroup } from "@/live/setup/service-text";

const SHORT_BAND: Record<(typeof frequencyBands)[number]["label"], string> = {
    "Up to 10 min": "≤10",
    "Up to 15 min": "≤15",
    "Up to 30 min": "≤30",
    "Over 30 min": ">30 min",
    Rare: "Rare",
    "No trips": "None",
};

export const bandColor = (color: string) =>
    ({ "--band": color }) as CSSProperties;

/** With `points`, lists only the bands that one line's stops use. */
export function FrequencyKey({ points }: { points?: readonly StopService[] }) {
    const used =
        points &&
        new Set(
            leastFrequentByStop(points).map(
                (point) => frequencyBand(point).label,
            ),
        );
    return (
        <ul
            className="service-key num"
            aria-label="Map colors, time between pickups"
        >
            {frequencyBands.map(({ label, color }) =>
                used?.has(label) === false ? null : (
                    <li
                        key={label}
                        className="service-key__gap"
                        style={bandColor(color)}
                    >
                        {used ? (
                            label
                        ) : (
                            <>
                                <span aria-hidden="true">
                                    {SHORT_BAND[label]}
                                </span>
                                <span className="sr-only">{label}</span>
                            </>
                        )}
                    </li>
                ),
            )}
        </ul>
    );
}

/** Names the departure on show, or how many the counts cover. */
export function ReachKey({
    groups,
    departure,
    departures,
}: {
    groups: readonly ReachGroup[];
    departure: number | null;
    departures: number;
}) {
    return (
        <ul className="service-key num" aria-label="Hiding stops in reach">
            <li>
                {departure === null
                    ? `Of ${formatCount(departures)} departures`
                    : `Leaving at ${formatTime(departure)}`}
            </li>
            {groups.map(({ label, title, color, items }) => (
                <li key={label} style={bandColor(color)}>
                    <span className="service-dot" />
                    {title}
                    <strong>{formatCount(items.length)}</strong>
                </li>
            ))}
        </ul>
    );
}
