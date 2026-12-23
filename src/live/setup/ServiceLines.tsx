import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import type { PlayDay } from "@/live/plan";
import { HEADING } from "@/live/play/stops";
import { formatCount } from "@/live/setup/draft";
import type { LineService } from "@/live/setup/service";
import { frequencyBand } from "@/live/setup/service-map";
import {
    formatHours,
    lineCaveat,
    lineGap,
    otherWay,
    stopGap,
    stopsByBand,
} from "@/live/setup/service-text";
import { bandColor } from "@/live/setup/ServiceKey";
import { SearchField } from "@/live/setup/ServiceSearch";
import {
    searchRoutes,
    type TransitRoute,
    type TransitStop,
} from "@/live/transit";

export type Place = Pick<TransitStop, "id" | "name" | "lat" | "lng"> &
    Partial<Pick<TransitStop, "mode" | "direction">>;

export function LineList({
    lines,
    routeById,
    day,
    onOpen,
}: {
    lines: readonly LineService[];
    routeById: ReadonlyMap<string, TransitRoute>;
    day: PlayDay;
    onOpen: (routeId: string) => void;
}) {
    const [query, setQuery] = useState("");
    const matches = useMemo(() => {
        const routes = lines.flatMap(
            ({ routeId }) => routeById.get(routeId) ?? [],
        );
        const found = searchRoutes(routes, query);
        return new Map(found.map((route) => [route.id, route]));
    }, [lines, routeById, query]);

    if (lines.length === 0)
        return (
            <p className="empty">
                No RTD line picks up inside the border that day.
            </p>
        );
    return (
        <>
            <p className="help">Typical time between pickups</p>
            <SearchField
                value={query}
                onChange={setQuery}
                label="Search lines"
                placeholder="Line number or name"
            />
            {matches.size === 0 ? (
                <p className="empty">No line matches that search.</p>
            ) : null}
            <ol className="service-list" aria-label="Lines by frequency">
                {lines.map((line) => {
                    const route = matches.get(line.routeId);
                    const caveat = lineCaveat(line);
                    return route ? (
                        <li key={route.id}>
                            <button
                                type="button"
                                className="service-row"
                                data-route={route.id}
                                onClick={() => onOpen(route.id)}
                            >
                                <span
                                    className="service-badge num"
                                    style={bandColor(frequencyBand(line).color)}
                                >
                                    {route.code}
                                </span>
                                <span className="service-row__text">
                                    <span>{route.name}</span>
                                    {caveat ? (
                                        <span className="service-row__meta num">
                                            {caveat}
                                        </span>
                                    ) : null}
                                </span>
                                <strong className="num">{lineGap(line)}</strong>
                                <ChevronRight aria-hidden size={18} />
                            </button>
                        </li>
                    ) : null;
                })}
            </ol>
            <details className="service-notes">
                <summary>How we count</summary>
                <ul>
                    <li>
                        These are scheduled pickups from {formatHours(day)}{" "}
                        Denver time. They leave out delays and closures.
                    </li>
                    <li>
                        Every line with a pickup inside the border is here, even
                        one you left out of the game. Players can ride them all.
                    </li>
                    <li>
                        Each stop and direction counts on its own. At least half
                        of a line’s stops match its time or beat it.
                    </li>
                    <li>
                        The longest wait includes the time before the first
                        pickup and after the last one.
                    </li>
                    <li>
                        Rare means at least half of a line’s stops have one trip
                        or none.
                    </li>
                    <li>
                        Where lines share a street, the map colors it for the
                        most frequent one.
                    </li>
                    <li>
                        A frequent line may not go where you need. Check Reach
                        for trips from your start.
                    </li>
                </ul>
            </details>
        </>
    );
}

export function LineStops({
    line,
    route,
    placeOf,
    day,
    locatedId,
    drawn,
    onLocate,
}: {
    line: LineService;
    route: TransitRoute;
    placeOf: (stopId: string) => Place | undefined;
    day: PlayDay;
    locatedId?: string;
    drawn: boolean;
    onLocate: (place: Place, detail: string) => void;
}) {
    const groups = useMemo(() => {
        const name = (stopId: string) =>
            placeOf(stopId)?.name ?? `Stop ${stopId}`;
        return stopsByBand(line).map((group) => ({
            ...group,
            items: group.items
                .map((row) => ({ ...row, name: name(row.slower.stopId) }))
                .sort((a, b) =>
                    a.name.localeCompare(b.name, "en", { numeric: true }),
                ),
        }));
    }, [line, placeOf]);
    const idle = line.points.every(({ count }) => count === 0);
    const caveat = lineCaveat(line);

    return (
        <>
            <p className="num">
                <span className="service-row__meta">{route.name}</span>
                <br />
                {line.typicalMinutes !== null
                    ? `Every ${lineGap(line)} or better at most stops.${caveat ? ` ${caveat}.` : ""}`
                    : idle
                      ? `Runs that day, but not from ${formatHours(day)}.`
                      : `At least half of these stops have one trip or none from ${formatHours(day)}.`}
            </p>
            <p className="help">
                {drawn ? "Dots" : "Times"} show each stop’s less frequent
                direction.
            </p>
            {groups.map(({ label, color, items }) => (
                <section key={label} className="service-group">
                    <h3 style={bandColor(color)}>
                        <span className="service-dot" />
                        {label}
                        <span className="num">
                            {formatCount(items.length)}{" "}
                            {items.length === 1 ? "stop" : "stops"}
                        </span>
                    </h3>
                    <ul className="service-list">
                        {items.map((row) => {
                            const { stopId } = row.slower;
                            const place = placeOf(stopId);
                            const meta = [
                                place?.mode === "bus" &&
                                    place.direction &&
                                    HEADING[place.direction],
                                otherWay(row),
                            ].filter(Boolean);
                            return (
                                <li key={stopId}>
                                    <button
                                        type="button"
                                        className="service-row"
                                        disabled={!place}
                                        aria-pressed={stopId === locatedId}
                                        onClick={() =>
                                            place &&
                                            onLocate(place, stopGap(row.slower))
                                        }
                                    >
                                        <span className="service-row__text">
                                            <span>{row.name}</span>
                                            {meta.length > 0 ? (
                                                <span className="service-row__meta num">
                                                    {meta.join(" · ")}
                                                </span>
                                            ) : null}
                                        </span>
                                        <strong className="num">
                                            {stopGap(row.slower)}
                                        </strong>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </>
    );
}
