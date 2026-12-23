import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ComponentProps, useId, useMemo, useRef, useState } from "react";

import type { PlayDay } from "@/live/plan";
import { HEADING } from "@/live/play/stops";
import { formatCount, searchStops } from "@/live/setup/draft";
import type { ReachSample } from "@/live/setup/service";
import { countReached } from "@/live/setup/service-map";
import {
    describeSamples,
    formatTime,
    type ReachGroup,
} from "@/live/setup/service-text";
import { bandColor } from "@/live/setup/ServiceKey";
import { SearchField } from "@/live/setup/ServiceSearch";
import { describe } from "@/live/setup/StopPicker";
import { StartStar } from "@/live/StartStar";
import { StopGlyph } from "@/live/StopGlyph";
import type { TransitRoute, TransitStop } from "@/live/transit";

const PAGE = 20;

export type Origin = Pick<TransitStop, "id" | "name" | "lat" | "lng">;

export function OriginPicker({
    origin,
    start,
    stops,
    routeById,
    onChoose,
}: {
    origin?: Origin;
    start?: Origin;
    stops: readonly TransitStop[];
    routeById: ReadonlyMap<string, TransitRoute>;
    onChoose: (origin: Origin) => void;
}) {
    const [searching, setSearching] = useState(false);
    const [query, setQuery] = useState("");
    const field = useRef<HTMLInputElement>(null);
    const change = useRef<HTMLButtonElement>(null);
    const results = useMemo(() => searchStops(stops, query, 8), [stops, query]);

    const finish = () => {
        setSearching(false);
        setQuery("");
        requestAnimationFrame(() =>
            change.current?.focus({ preventScroll: true }),
        );
    };
    const choose = (stop: Origin) => {
        onChoose(stop);
        finish();
    };

    if (origin && !searching)
        return (
            <div className="service-origin">
                <StartStar />
                <p>
                    <span className="service-row__meta">
                        {origin.id === start?.id
                            ? "Leaving the meeting point"
                            : "Trying another start"}
                    </span>
                    <strong>{origin.name}</strong>
                </p>
                <button
                    ref={change}
                    type="button"
                    className="secondary compact"
                    onClick={() => {
                        setSearching(true);
                        requestAnimationFrame(() => field.current?.focus());
                    }}
                >
                    Change<span className="sr-only"> start</span>
                </button>
            </div>
        );
    return (
        <div className="service-search">
            <p>
                {origin
                    ? "Try another start. Your game keeps its own."
                    : "Choose a start to check from. It stays out of your game setup."}
            </p>
            <SearchField
                ref={field}
                value={query}
                onChange={setQuery}
                onCancel={origin && finish}
                label="Search starts"
                placeholder="Station or stop name"
            />
            {results.length > 0 ? (
                <ul className="service-list" aria-label="Matching starts">
                    {results.map((stop) => (
                        <li key={stop.id}>
                            <button
                                type="button"
                                className="service-row"
                                onClick={() => choose(stop)}
                            >
                                <StopGlyph mode={stop.mode} />
                                <span className="service-row__text">
                                    <span>{stop.name}</span>
                                    <span className="service-row__meta num">
                                        {describe(stop, routeById)}
                                    </span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            ) : query.trim().length >= 2 ? (
                <p className="empty">
                    No stop with service that day matches that name.
                </p>
            ) : null}
            {origin ? (
                <div className="button-row">
                    {start && start.id !== origin.id ? (
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() => choose(start)}
                        >
                            Use the meeting point
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={finish}
                    >
                        Cancel
                    </button>
                </div>
            ) : null}
        </div>
    );
}

function DepartureChart({
    samples,
    total,
    departure,
    onDeparture,
}: {
    samples: readonly ReachSample[];
    total: number;
    departure: number | null;
    onDeparture: (departureMinutes: number | null) => void;
}) {
    const name = useId();
    const counts = samples.map(({ reachedIds }) => reachedIds.length);
    const [fewest, most] = [Math.min(...counts), Math.max(...counts)];
    const timeOf = (count: number) =>
        formatTime(samples[counts.indexOf(count)].departureMinutes);
    const index = samples.findIndex(
        ({ departureMinutes }) => departureMinutes === departure,
    );
    const step = (by: number) => () =>
        onDeparture(samples[index + by].departureMinutes);

    return (
        <fieldset className="departures">
            <legend>Hiding stops in reach, by departure</legend>
            <div className="departures__bars">
                {samples.map(({ departureMinutes }, i) => (
                    <label key={departureMinutes}>
                        <input
                            type="radio"
                            name={name}
                            checked={i === index}
                            onChange={() => onDeparture(departureMinutes)}
                        />
                        <span className="sr-only">
                            {formatTime(departureMinutes)},{" "}
                            {formatCount(counts[i])} of {formatCount(total)}{" "}
                            stops
                        </span>
                        <span
                            className="departures__bar"
                            style={{ height: `${(counts[i] / total) * 100}%` }}
                        />
                    </label>
                ))}
            </div>
            <div className="departures__axis num" aria-hidden="true">
                <span>{formatTime(samples[0].departureMinutes)}</span>
                {samples.length > 1 ? (
                    <span>
                        {formatTime(
                            samples[samples.length - 1].departureMinutes,
                        )}
                    </span>
                ) : null}
            </div>
            <div className="departures__pick">
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Earlier departure"
                    disabled={index <= 0}
                    onClick={step(-1)}
                >
                    <ChevronLeft aria-hidden size={20} />
                </button>
                <p className="num" role="status">
                    {index < 0 ? (
                        fewest === most ? (
                            <>
                                <strong>
                                    {formatCount(most)} of {formatCount(total)}
                                </strong>{" "}
                                stops at every departure
                            </>
                        ) : (
                            <>
                                <strong>
                                    {formatCount(fewest)} to {formatCount(most)}
                                </strong>{" "}
                                of {formatCount(total)} stops. Fewest at{" "}
                                {timeOf(fewest)}, most at {timeOf(most)}.
                            </>
                        )
                    ) : (
                        <>
                            Leaving at{" "}
                            {formatTime(samples[index].departureMinutes)}
                            <br />
                            <strong>
                                {formatCount(counts[index])} of{" "}
                                {formatCount(total)}
                            </strong>{" "}
                            stops
                        </>
                    )}
                </p>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Later departure"
                    disabled={index === samples.length - 1}
                    onClick={step(1)}
                >
                    <ChevronRight aria-hidden size={20} />
                </button>
            </div>
            <label className="departures__all">
                <input
                    type="radio"
                    name={name}
                    checked={index < 0}
                    onChange={() => onDeparture(null)}
                />
                Show all departures together
            </label>
        </fieldset>
    );
}

function ReachRows({
    stops,
    hitsOf,
    locatedId,
    onLocate,
}: {
    stops: readonly TransitStop[];
    hitsOf: (stopId: string) => string;
    locatedId?: string;
    onLocate: (stop: TransitStop) => void;
}) {
    return (
        <ul className="service-list">
            {stops.map((stop) => (
                <li key={stop.id}>
                    <button
                        type="button"
                        className="service-row"
                        aria-pressed={stop.id === locatedId}
                        onClick={() => onLocate(stop)}
                    >
                        <StopGlyph mode={stop.mode} />
                        <span className="service-row__text">
                            <span>{stop.name}</span>
                            {stop.mode === "bus" && stop.direction ? (
                                <span className="service-row__meta">
                                    {HEADING[stop.direction]}
                                </span>
                            ) : null}
                        </span>
                        <strong className="num">{hitsOf(stop.id)}</strong>
                    </button>
                </li>
            ))}
        </ul>
    );
}

function ReachList({
    group: { title, color, items },
    ...rows
}: { group: ReachGroup } & Omit<ComponentProps<typeof ReachRows>, "stops">) {
    const [limit, setLimit] = useState(PAGE);
    const rest = items.length - limit;
    return (
        <details className="service-group">
            <summary style={bandColor(color)}>
                <span className="service-dot" />
                {title}
                <span className="num">{formatCount(items.length)}</span>
            </summary>
            <ReachRows stops={items.slice(0, limit)} {...rows} />
            {rest > 0 ? (
                <button
                    type="button"
                    className="secondary compact"
                    onClick={() => setLimit(limit + PAGE)}
                >
                    Show {formatCount(Math.min(PAGE, rest))} more
                </button>
            ) : null}
        </details>
    );
}

export function ReachResults({
    stops,
    samples,
    groups,
    day,
    hidingMinutes,
    departure,
    onDeparture,
    locatedId,
    onLocate,
}: {
    /** Sorted by name. */
    stops: readonly TransitStop[];
    samples: readonly ReachSample[];
    groups: readonly ReachGroup[];
    day: PlayDay;
    hidingMinutes: number;
    departure: number | null;
    onDeparture: (departureMinutes: number | null) => void;
    locatedId?: string;
    onLocate: (stop: TransitStop) => void;
}) {
    const [query, setQuery] = useState("");
    const found = useMemo(
        () => searchStops(stops, query, PAGE),
        [stops, query],
    );
    const reached = useMemo(() => countReached(samples), [samples]);
    const rows = {
        hitsOf: (id: string) => `${reached.get(id) ?? 0} of ${samples.length}`,
        locatedId,
        onLocate,
    };

    return (
        <>
            <DepartureChart
                samples={samples}
                total={stops.length}
                departure={departure}
                onDeparture={onDeparture}
            />
            <p className="help num">
                {describeSamples(samples, day, hidingMinutes)}
            </p>
            <section className="service-stops">
                <h3>Departures that reach each stop</h3>
                <SearchField
                    value={query}
                    onChange={setQuery}
                    label="Search hiding stops"
                    placeholder="Hiding stop name"
                />
                {query.trim().length < 2 ? (
                    groups.map((group) => (
                        <ReachList key={group.title} group={group} {...rows} />
                    ))
                ) : found.length > 0 ? (
                    <ReachRows stops={found} {...rows} />
                ) : (
                    <p className="empty">No hiding stop matches that name.</p>
                )}
            </section>
        </>
    );
}

export function ReachNotes({ total }: { total: number }) {
    return (
        <details className="service-notes">
            <summary>How we count</summary>
            <ul>
                <li>
                    These are estimates from RTD’s published schedule, with
                    walking and time to change. They leave out delays, closures
                    and your walking route. Times are Denver time.
                </li>
                <li>
                    Trips can use any RTD line, even one you left out of the
                    game, with up to three rides.
                </li>
                <li>
                    A stop counts when a ride gets you there. One you can walk
                    to from the start may still show as missed.
                </li>
                <li>
                    Every departure is checked against the same{" "}
                    {formatCount(total)} hiding stops. A time between two
                    departures can differ from both.
                </li>
            </ul>
        </details>
    );
}
