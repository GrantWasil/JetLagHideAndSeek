import { useMemo, useState } from "react";

import type { PlayDay } from "@/live/plan";
import { HEADING, routeLabel } from "@/live/play/stops";
import { formatCount, searchStops } from "@/live/setup/draft";
import {
    formatPickups,
    formatRate,
    heatColor,
    type HeatGroup,
    type HeatStop,
    stopsByHeat,
} from "@/live/setup/heat";
import { HEAT_OPACITY } from "@/live/setup/HeatLayer";
import { formatHours } from "@/live/setup/service-text";
import { bandColor } from "@/live/setup/ServiceKey";
import { SearchField } from "@/live/setup/ServiceSearch";
import { StopGlyph } from "@/live/StopGlyph";

const PAGE = 50;

const onMap = (level: number) =>
    `rgb(${heatColor(level).map(Math.round).join(" ")} / ${HEAT_OPACITY})`;
export const HEAT_RAMP = `linear-gradient(to right, ${[2, 3, 4, 5].map(onMap).join(", ")})`;

export function HeatSwatches() {
    return (
        <ul className="service-key" aria-label="Pickups an hour, best line">
            <li className="sr-only">
                Red is 1 or less, ocher is 2, green is 4 and dark green is 6 or
                more
            </li>
            <li style={bandColor(onMap(1))}>
                <span className="heat-swatch" />1 pickup
            </li>
            <li style={bandColor(onMap(0))}>
                <span className="heat-swatch" />
                None
            </li>
            <li>
                <span className="heat-swatch heat-swatch--clear" />
                No stop
            </li>
        </ul>
    );
}

export function HeatKey() {
    return (
        <div className="heat-key num">
            <p>Pickups an hour, best line</p>
            <div aria-hidden="true">
                <div className="heat-ramp" style={{ background: HEAT_RAMP }} />
                <div className="heat-ticks">
                    <span>1 or less</span>
                    <span>2</span>
                    <span>4</span>
                    <span>6+</span>
                </div>
            </div>
            <HeatSwatches />
        </div>
    );
}

export function describeHeat(stop: HeatStop): string {
    const line = routeLabel(stop.route);
    if (stop.count === 0) return `${line}, no pickups in these hours.`;
    if (stop.count === 1) return `${line}, 1 pickup in these hours.`;
    const rate = formatRate(stop).toLowerCase();
    return `${line}, ${formatPickups(stop.count)} one way, ${rate}.`;
}

type RowProps = {
    locatedId?: string;
    onLocate: (stop: HeatStop) => void;
};

function HeatRows({
    stops,
    locatedId,
    onLocate,
}: RowProps & { stops: readonly HeatStop[] }) {
    const [limit, setLimit] = useState(PAGE);
    const rest = stops.length - limit;
    return (
        <>
            <ul className="service-list">
                {stops.slice(0, limit).map((stop) => (
                    <li key={stop.id}>
                        <button
                            type="button"
                            className="service-row"
                            aria-pressed={stop.id === locatedId}
                            onClick={() => onLocate(stop)}
                        >
                            <StopGlyph mode={stop.route.mode} />
                            <span className="service-row__text">
                                <span>{stop.name}</span>
                                <span className="service-row__meta num">
                                    {[
                                        routeLabel(stop.route),
                                        stop.route.mode === "bus" &&
                                            stop.direction &&
                                            HEADING[stop.direction],
                                        stop.count > 1 &&
                                            formatPickups(stop.count),
                                    ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                </span>
                            </span>
                            <strong className="num">{formatRate(stop)}</strong>
                        </button>
                    </li>
                ))}
            </ul>
            {rest > 0 ? (
                <button
                    type="button"
                    className="secondary compact heat-more"
                    onClick={() => setLimit(limit + PAGE)}
                >
                    Show {formatCount(Math.min(PAGE, rest))} more
                </button>
            ) : null}
        </>
    );
}

function HeatGroupRows({
    group: { label, color, items },
    ...rows
}: RowProps & { group: HeatGroup }) {
    const [open, setOpen] = useState(false);
    return (
        <details
            className="service-group"
            onToggle={({ currentTarget }) => setOpen(currentTarget.open)}
        >
            <summary style={bandColor(color)}>
                <span className="service-dot" />
                {label}
                <span className="num">{formatCount(items.length)}</span>
            </summary>
            {open ? <HeatRows stops={items} {...rows} /> : null}
        </details>
    );
}

export function HeatList({
    stops,
    day,
    ...rows
}: RowProps & { stops: readonly HeatStop[]; day: PlayDay }) {
    const [query, setQuery] = useState("");
    const groups = useMemo(() => stopsByHeat(stops), [stops]);
    const searching = query.trim().length >= 2;
    const found = useMemo(
        () => searchStops(stops, query, stops.length),
        [stops, query],
    );

    if (stops.length === 0)
        return (
            <p className="empty">
                No RTD line picks up inside the border that day.
            </p>
        );
    return (
        <>
            {stops[0].count === 0 ? (
                <p>
                    No stop inside the border has a pickup from{" "}
                    {formatHours(day)}. Try other hours.
                </p>
            ) : null}
            <section className="service-stops">
                <h3 className="num">
                    {formatCount(stops.length)}{" "}
                    {stops.length === 1 ? "stop" : "stops"} by best line
                </h3>
                <SearchField
                    value={query}
                    onChange={setQuery}
                    label="Search all stops"
                    placeholder="Station or stop name"
                />
                <p className="help num" role="status">
                    {!searching
                        ? null
                        : found.length === 0
                          ? "No stop matches that name."
                          : `${formatCount(found.length)} ${found.length === 1 ? "match" : "matches"}`}
                </p>
                {searching ? (
                    <HeatRows key={query} stops={found} {...rows} />
                ) : (
                    groups.map((group) => (
                        <HeatGroupRows
                            key={group.label}
                            group={group}
                            {...rows}
                        />
                    ))
                )}
            </section>
            <details className="service-notes">
                <summary>How we count</summary>
                <ul>
                    <li>
                        These are scheduled pickups from {formatHours(day)}{" "}
                        Denver time. They leave out delays and closures.
                    </li>
                    <li>
                        Each stop counts once, for the one line and direction
                        with the most pickups across all of these hours. Other
                        lines aren’t added, so the stop can have more service.
                    </li>
                    <li>
                        The hourly number is an average. A line can still leave
                        a long gap. Open it under Lines to see the longest wait.
                    </li>
                    <li>
                        Each patch of the map takes its color from the most
                        frequent stop a short walk away. More stops don’t make
                        it greener. Ground without color has no stop nearby. The
                        list has each stop’s own number.
                    </li>
                    <li>
                        All scheduled RTD stops on or inside the border are
                        here, including stops you left out of the game. Stops
                        that only drop people off show no pickups.
                    </li>
                </ul>
            </details>
        </>
    );
}
