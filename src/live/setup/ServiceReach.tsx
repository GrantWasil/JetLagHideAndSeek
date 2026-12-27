import { ChevronLeft, ChevronRight } from "lucide-react";
import {
    type ComponentProps,
    type MouseEvent,
    type PointerEvent,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";

import type { PlayDay } from "@/live/plan";
import { HEADING } from "@/live/play/stops";
import { formatCount, searchStops } from "@/live/setup/draft";
import type { ReachProfile } from "@/live/setup/service";
import type { ReachTally } from "@/live/setup/service-map";
import {
    describeAddedReach,
    describeDepartures,
    formatTime,
    reachCount,
    type ReachGroup,
} from "@/live/setup/service-text";
import { bandColor } from "@/live/setup/ServiceKey";
import { SearchField } from "@/live/setup/ServiceSearch";
import { describe } from "@/live/setup/StopPicker";
import { StartStar } from "@/live/StartStar";
import { StopGlyph } from "@/live/StopGlyph";
import type { TransitRoute, TransitStop } from "@/live/transit";

const PAGE = 20;
const DRAG_START_PX = 6;

export type ReachProfiles = { rides: ReachProfile; withRuns: ReachProfile };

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

function outline(counts: Uint16Array, total: number): string {
    const steps = Array.from(
        counts,
        (count, i) => `V${total - count}H${i + 1}`,
    );
    return `M0 ${total}${steps.join("")}V${total}Z`;
}

function DepartureChart({
    profile: { startMinute, counts },
    total,
    departure,
    onDeparture,
}: {
    profile: ReachProfile;
    total: number;
    departure: number | null;
    onDeparture: (departure: number | null) => void;
}) {
    const press = useRef({ x: 0, y: 0, dragging: false });
    const slider = useRef<HTMLInputElement>(null);
    const path = useMemo(() => outline(counts, total), [counts, total]);
    const [fewest, most] = useMemo(
        () => [Math.min(...counts), Math.max(...counts)],
        [counts],
    );
    const last = startMinute + counts.length - 1;
    const timeOf = (count: number) =>
        formatTime(startMinute + counts.indexOf(count));

    const pick = ({ currentTarget, clientX }: MouseEvent<HTMLElement>) => {
        const { left, width } = currentTarget.getBoundingClientRect();
        const minute = Math.floor(((clientX - left) / width) * counts.length);
        onDeparture(
            Math.min(Math.max(startMinute + minute, startMinute), last),
        );
    };
    const drag = (event: PointerEvent<HTMLElement>) => {
        if (event.buttons !== 1) return;
        const { x, y, dragging } = press.current;
        if (!dragging) {
            const across = Math.abs(event.clientX - x);
            const down = Math.abs(event.clientY - y);
            if (across < DRAG_START_PX || across < down) return;
            press.current.dragging = true;
            event.currentTarget.setPointerCapture(event.pointerId);
        }
        pick(event);
    };

    const readout = (
        <p className="num" role="status">
            {departure !== null ? (
                <>
                    Leaving at <strong>{formatTime(departure)}</strong>
                    <br />
                    <strong>
                        {formatCount(counts[departure - startMinute])} of{" "}
                        {formatCount(total)}
                    </strong>{" "}
                    stops
                </>
            ) : fewest === most ? (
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
                    of {formatCount(total)}
                    <br />
                    Fewest {timeOf(fewest)}, most {timeOf(most)}
                </>
            )}
        </p>
    );

    return (
        <fieldset className="departures">
            <legend>Hiding stops in reach, by departure</legend>
            {counts.length === 1 ? (
                readout
            ) : (
                <>
                    <div className="departures__pick">
                        <button
                            type="button"
                            className="icon-button"
                            aria-label="One minute earlier"
                            disabled={
                                departure === null || departure === startMinute
                            }
                            onClick={() =>
                                departure !== null && onDeparture(departure - 1)
                            }
                        >
                            <ChevronLeft aria-hidden size={20} />
                        </button>
                        {readout}
                        <button
                            type="button"
                            className="icon-button"
                            aria-label={
                                departure === null
                                    ? "First departure"
                                    : "One minute later"
                            }
                            disabled={departure === last}
                            onClick={() =>
                                onDeparture(
                                    departure === null
                                        ? startMinute
                                        : departure + 1,
                                )
                            }
                        >
                            <ChevronRight aria-hidden size={20} />
                        </button>
                    </div>
                    <div
                        className="departures__chart"
                        onPointerDown={({ clientX: x, clientY: y }) => {
                            press.current = { x, y, dragging: false };
                        }}
                        onPointerMove={drag}
                        onClick={(event) => {
                            pick(event);
                            slider.current?.focus({ preventScroll: true });
                        }}
                    >
                        <svg
                            viewBox={`0 0 ${counts.length} ${total}`}
                            preserveAspectRatio="none"
                            aria-hidden="true"
                        >
                            <path d={path} />
                        </svg>
                        <input
                            ref={slider}
                            type="range"
                            aria-label="Departure time"
                            aria-valuetext={
                                departure === null
                                    ? "All departures together"
                                    : formatTime(departure)
                            }
                            min={startMinute - 1}
                            max={last}
                            value={departure ?? startMinute - 1}
                            onChange={({ target }) =>
                                onDeparture(
                                    target.valueAsNumber < startMinute
                                        ? null
                                        : target.valueAsNumber,
                                )
                            }
                        />
                        {departure !== null ? (
                            <span
                                className="departures__mark"
                                style={{
                                    left: `${((departure - startMinute + 0.5) / counts.length) * 100}%`,
                                }}
                            />
                        ) : null}
                    </div>
                    <div className="departures__axis num" aria-hidden="true">
                        <span>{formatTime(startMinute)}</span>
                        <span>Tap or drag</span>
                        <span>{formatTime(last)}</span>
                    </div>
                    <label className="service-check num">
                        <input
                            type="checkbox"
                            checked={departure === null}
                            onChange={({ target }) =>
                                onDeparture(target.checked ? null : startMinute)
                            }
                        />
                        Show all {formatCount(counts.length)} departures
                        together
                    </label>
                </>
            )}
        </fieldset>
    );
}

function FinalRunOption({
    profiles: { rides, withRuns },
    checked,
    onChange,
    departure,
}: {
    profiles: ReachProfiles;
    checked: boolean;
    onChange: (checked: boolean) => void;
    departure: number | null;
}) {
    const helpId = useId();
    return (
        <div className="final-run">
            <label className="service-check">
                <input
                    type="checkbox"
                    checked={checked}
                    aria-describedby={helpId}
                    onChange={({ target }) => onChange(target.checked)}
                />
                Add a final run
            </label>
            <p id={helpId} className="help num">
                {checked ? (
                    <strong>
                        {describeAddedReach(rides, withRuns, departure)}{" "}
                    </strong>
                ) : null}
                This estimate allows a run of up to half a mile from any RTD
                stop at 12 minutes a mile. You can run farther in the game.
            </p>
        </div>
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
    profiles,
    finalRun,
    onFinalRun,
    reach: { hits, total },
    groups,
    day,
    hidingMinutes,
    departure,
    onDeparture,
    locatedId,
    onLocate,
}: {
    stops: readonly TransitStop[];
    profiles: ReachProfiles;
    finalRun: boolean;
    onFinalRun: (finalRun: boolean) => void;
    reach: ReachTally;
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
    const rows = {
        hitsOf: (id: string) => reachCount(hits.get(id) ?? 0, total),
        locatedId,
        onLocate,
    };

    return (
        <>
            <FinalRunOption
                profiles={profiles}
                checked={finalRun}
                onChange={onFinalRun}
                departure={departure}
            />
            <DepartureChart
                profile={finalRun ? profiles.withRuns : profiles.rides}
                total={stops.length}
                departure={departure}
                onDeparture={onDeparture}
            />
            <p className="help num">{describeDepartures(day, hidingMinutes)}</p>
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
                    Use Reach to plan your trip. A listed stop counts if you get
                    there in time, even when the estimate says it’s out of
                    reach.
                </li>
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
                    Trips need at least one ride. With the final run off, we
                    count only drop-offs at the hiding stop.
                </li>
                <li>
                    With a final run, you can get off elsewhere and run to the
                    hiding stop before time runs out. The estimate leaves out
                    street crossings. Your game’s stops stay the same.
                </li>
                <li>
                    Every whole minute in the hours counts as one departure,
                    checked against the same {formatCount(total)} hiding stops.
                </li>
                <li>
                    “Every time” means the schedule works at each of those
                    minutes. It isn’t a promise. One late ride can make you miss
                    the next.
                </li>
            </ul>
        </details>
    );
}
