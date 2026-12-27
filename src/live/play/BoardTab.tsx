import { ExternalLink, RotateCw } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import type { Board, BoardStop, StartStop } from "@/live/board";
import { formatDate } from "@/live/setup/draft";
import { StartStar } from "@/live/StartStar";

import type { DataStatus } from "./hooks";
import {
    formatCount,
    formatMiles,
    type RouteIndex,
    routeLabel,
    stopMeta,
} from "./stops";
import { StopSearch } from "./ui";

const LINKS = {
    gtfs: "https://www.rtd-denver.com/open-records/open-spatial-information/gtfs",
    alerts: "https://www.rtd-denver.com/service-alerts",
    census: "https://tigerweb.geo.census.gov/",
    osm: "https://www.openstreetmap.org/copyright",
    odbl: "https://opendatacommons.org/licenses/odbl/1-0/",
    places: "/live/denver-landmarks.json",
    areas: "/live/denver-areas.json",
};

function Out({ href, children }: { href: string; children: ReactNode }) {
    const external = href.startsWith("http");
    return (
        <a
            href={href}
            {...(external && { target: "_blank", rel: "noopener noreferrer" })}
        >
            {children}
            {external ? <ExternalLink aria-hidden size={13} /> : null}
        </a>
    );
}

export function BoardTab({
    board,
    name,
    days,
    routes,
    inspectedId,
    placesStatus,
    onRetryPlaces,
    onInspect,
    onShowStart,
}: {
    board: Board;
    name: string | undefined;
    days: ReactNode;
    routes: RouteIndex;
    inspectedId: string | undefined;
    placesStatus: DataStatus;
    onRetryPlaces: () => void;
    onInspect: (stop: BoardStop) => void;
    onShowStart: (start: StartStop) => void;
}) {
    const { setup, startStop } = board;
    const counts = useMemo(() => {
        const rail = board.stops.filter((stop) => stop.mode === "rail").length;
        return { rail, bus: board.stops.length - rail };
    }, [board]);
    const sortedRoutes = useMemo(
        () =>
            [...board.routes].sort(
                (a, b) =>
                    (a.mode === b.mode ? 0 : a.mode === "rail" ? -1 : 1) ||
                    a.code.localeCompare(b.code, "en", { numeric: true }),
            ),
        [board],
    );

    return (
        <div className="play-scroll">
            {days}
            {startStop ? (
                <section className="play-section" aria-labelledby="start-title">
                    <h2 id="start-title">Start</h2>
                    <div className="start-row">
                        <StartStar />
                        <p>
                            <strong>{startStop.name}</strong>
                            <span className="play-muted small">
                                {stopMeta(
                                    { ...startStop, routeIds: [] },
                                    routes,
                                )}
                            </span>
                        </p>
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() => onShowStart(startStop)}
                        >
                            Show on map
                            <span className="sr-only"> start</span>
                        </button>
                    </div>
                    <p className="play-muted small">
                        This is the game’s meeting point for both teams. It
                        stays the same when you swap roles.
                    </p>
                </section>
            ) : null}
            <section className="play-section" aria-labelledby="board-title">
                <h2 id="board-title">This game</h2>
                <dl className="play-facts">
                    {name ? (
                        <div>
                            <dt>Name</dt>
                            <dd>{name}</dd>
                        </div>
                    ) : null}
                    <div>
                        <dt>Schedule</dt>
                        <dd>{formatDate(setup.date, true)}</dd>
                    </div>
                    <div>
                        <dt>Size</dt>
                        <dd>{setup.size === "small" ? "Small" : "Medium"}</dd>
                    </div>
                    <div>
                        <dt>Hiding time</dt>
                        <dd className="num">{setup.hidingMinutes} min</dd>
                    </div>
                    <div>
                        <dt>Zone radius</dt>
                        <dd className="num">
                            {formatMiles(setup.radiusMiles)}
                        </dd>
                    </div>
                    <div>
                        <dt>Stops</dt>
                        <dd className="num">
                            {formatCount(board.stops.length)} (
                            {formatCount(counts.rail)} rail,{" "}
                            {formatCount(counts.bus)} bus)
                        </dd>
                    </div>
                </dl>
            </section>
            <section className="play-section" aria-labelledby="rules-title">
                <h2 id="rules-title">Rules in this app</h2>
                <ul className="play-rules">
                    <li>
                        The hiding team starts the countdown, then locks one
                        stop with I’m here. Their zone is the{" "}
                        {formatMiles(setup.radiusMiles)} circle around it.
                    </li>
                    <li>
                        Seeking starts when the countdown ends and a stop is
                        locked.
                    </li>
                    <li>
                        Seekers ask one question at a time. The hiders answer
                        from anywhere in their zone.
                    </li>
                    <li>
                        Either team taps Found when the seekers reach the
                        hiders. The time runs from the start of seeking.
                    </li>
                    <li>
                        Answers are due in 5 minutes, or 10 when the question
                        asks for a photo. The score clock waits while an answer
                        is overdue, and the hiders skip the draw.
                    </li>
                    <li>
                        Either team can pause for a rest, and add or undo
                        bonuses and penalties under the round’s score.
                    </li>
                    <li>Handle curses by text.</li>
                </ul>
            </section>
            <section className="play-section" aria-labelledby="stops-title">
                <h2 id="stops-title">Stops and routes</h2>
                <StopSearch
                    stops={board.stops}
                    routes={routes}
                    label="Find a stop in the game"
                    selectedId={inspectedId ?? ""}
                    onPick={onInspect}
                />
                <ul className="play-routes" aria-label="Routes in the game">
                    {sortedRoutes.map((route) => (
                        <li key={route.id}>
                            <span
                                className="play-route-swatch"
                                aria-hidden="true"
                                style={{
                                    background: route.color
                                        ? `#${route.color}`
                                        : undefined,
                                }}
                            />
                            <span>
                                {routeLabel(route)}
                                <span className="play-muted small">
                                    {" "}
                                    {route.name}
                                </span>
                            </span>
                        </li>
                    ))}
                </ul>
            </section>
            <section className="play-section" aria-labelledby="data-title">
                <h2 id="data-title">Data</h2>
                <p className="play-muted small">
                    Stops and routes come from RTD’s published schedule for the
                    game date. Detours, closures and delays aren’t included.
                    This app is independent of RTD.
                </p>
                <ul className="play-links">
                    <li>
                        <Out href={LINKS.gtfs}>RTD schedule data (GTFS)</Out>
                    </li>
                    <li>
                        <Out href={LINKS.alerts}>RTD service alerts</Out>
                    </li>
                    <li>
                        Counties and cities:{" "}
                        <Out href={LINKS.census}>
                            U.S. Census Bureau TIGERweb
                        </Out>{" "}
                        (<Out href={LINKS.areas}>area file</Out>)
                    </li>
                    <li>
                        Places ©{" "}
                        <Out href={LINKS.osm}>OpenStreetMap contributors</Out>,{" "}
                        <Out href={LINKS.odbl}>ODbL 1.0</Out> (
                        <Out href={LINKS.places}>places file</Out>). Community
                        data can miss places.
                    </li>
                </ul>
                <p className="play-muted small" aria-live="polite">
                    {placesStatus === "ready"
                        ? "Place and area data is loaded. Answers are worked out on this phone."
                        : placesStatus === "loading"
                          ? "Loading place and area data…"
                          : "Place and area data didn't load. Radius, thermometer, route and custom questions still work."}
                </p>
                {placesStatus === "failed" ? (
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={onRetryPlaces}
                    >
                        <RotateCw aria-hidden size={16} />
                        Load place data again
                    </button>
                ) : null}
            </section>
        </div>
    );
}
