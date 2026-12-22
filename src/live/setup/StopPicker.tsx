import { Search } from "lucide-react";
import { type ComponentProps, type ReactNode, useMemo, useState } from "react";

import { HEADING } from "@/live/play/stops";
import { formatCount, searchStops } from "@/live/setup/draft";
import { StartStar } from "@/live/StartStar";
import { StopCard } from "@/live/StopCard";
import { StopGlyph } from "@/live/StopGlyph";
import type { TransitRoute, TransitStop } from "@/live/transit";

export type StopStatus =
    | "in"
    | "excluded"
    | "filtered"
    | "offRoute"
    | "outside"
    | "pickupOnly";

const STATUS_TEXT: Record<StopStatus, string> = {
    in: "In the game",
    excluded: "Excluded",
    filtered: "Not a suggested stop",
    offRoute: "Not on a chosen route",
    outside: "Outside the border",
    pickupOnly: "Riders can’t get off here",
};

const ACTION: Partial<Record<StopStatus, string>> = {
    in: "Exclude",
    excluded: "Restore",
    filtered: "Add",
};

export function describe(
    stop: TransitStop,
    routeById: ReadonlyMap<string, TransitRoute>,
): string {
    if (!stop.routeIds.length) return "No service on this date";
    const codes = stop.routeIds.map((id) => routeById.get(id)?.code ?? id);
    const listed =
        codes.length > 5
            ? `${codes.slice(0, 5).join(", ")} +${codes.length - 5}`
            : codes.join(", ");
    return [
        stop.mode === "rail" ? "Rail" : "Bus",
        listed,
        stop.direction ? HEADING[stop.direction] : "",
    ]
        .filter(Boolean)
        .join(" · ");
}

function StopAction({
    stop,
    status,
    onExclude,
}: {
    stop: TransitStop;
    status: StopStatus;
    onExclude?: (ids: string[], excluded: boolean) => void;
}) {
    const label = ACTION[status];
    if (!label || !onExclude) return null;
    return (
        <button
            type="button"
            className="secondary compact"
            onClick={() => onExclude([stop.id], status === "in")}
        >
            {label}
            <span className="sr-only"> {stop.name}</span>
        </button>
    );
}

const START_TEXT = {
    game: "Start for both teams",
    trial: "Trial start",
};

export function SetupStopCard({
    stop,
    status,
    start,
    onExclude,
    onStart,
    onClearStart,
    ...card
}: Omit<ComponentProps<typeof StopCard>, "status" | "children"> & {
    status: StopStatus;
    start?: keyof typeof START_TEXT;
    onExclude?: (ids: string[], excluded: boolean) => void;
    onStart: () => void;
    onClearStart?: () => void;
}) {
    const startAction =
        status === "pickupOnly" ? undefined : start ? onClearStart : onStart;
    return (
        <StopCard
            {...card}
            stop={stop}
            status={
                <>
                    <p className={`stop-status is-${status}`}>
                        {STATUS_TEXT[status]}
                    </p>
                    {start ? (
                        <p className="stop-status is-start">
                            {START_TEXT[start]}
                        </p>
                    ) : null}
                </>
            }
        >
            <div className="stop-card__actions">
                {startAction ? (
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={startAction}
                    >
                        <StartStar />
                        {start ? "Clear start" : "Use as start"}
                    </button>
                ) : null}
                <StopAction stop={stop} status={status} onExclude={onExclude} />
            </div>
        </StopCard>
    );
}

export function StopPicker({
    inside,
    outside,
    edge,
    excluded,
    statusOf,
    routeById,
    suggested,
    onExclude,
    onShow,
    children,
}: {
    inside: readonly TransitStop[];
    outside: readonly TransitStop[];
    edge: readonly TransitStop[];
    excluded: readonly TransitStop[];
    statusOf: (stop: TransitStop) => StopStatus;
    routeById: ReadonlyMap<string, TransitRoute>;
    suggested: boolean;
    onExclude: (ids: string[], excluded: boolean) => void;
    onShow: (stop: TransitStop) => void;
    children: ReactNode;
}) {
    const [query, setQuery] = useState("");
    const [edgeLimit, setEdgeLimit] = useState(20);
    const [excludedLimit, setExcludedLimit] = useState(20);
    const results = useMemo(() => searchStops(inside, query), [inside, query]);
    const beyond = useMemo(
        () => searchStops(outside, query, 8),
        [outside, query],
    );
    const short = query.trim().length === 1;

    const row = (stop: TransitStop) => {
        const status = statusOf(stop);
        return (
            <li key={stop.id} className="stop-row">
                <button
                    type="button"
                    className="stop-row__main"
                    disabled={!stop.routeIds.length}
                    onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true });
                        onShow(stop);
                    }}
                >
                    <StopGlyph mode={stop.mode} />
                    <span>
                        <span className="stop-row__name">{stop.name}</span>
                        <span className="stop-row__meta">
                            {describe(stop, routeById)}
                        </span>
                        {status === "in" ? null : (
                            <span className={`stop-status is-${status}`}>
                                {STATUS_TEXT[status]}
                            </span>
                        )}
                    </span>
                </button>
                <StopAction stop={stop} status={status} onExclude={onExclude} />
            </li>
        );
    };

    return (
        <div className="stop-picker">
            {children}
            <label className="search-field">
                <Search aria-hidden size={18} />
                <input
                    id="setup-stop-search"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Stop name, like Union Station"
                    aria-label="Search stops inside the border or outside it"
                    autoComplete="off"
                    enterKeyHint="search"
                />
            </label>
            <p className="muted small">
                {short
                    ? "Type at least 2 letters."
                    : `Search, or tap a stop on the map to exclude it, ${suggested ? "add" : "restore"} it or use it as the start.`}
            </p>
            {results.length > 0 ? (
                <ul className="stop-list" aria-label="Matching stops">
                    {results.map(row)}
                </ul>
            ) : query.trim().length >= 2 ? (
                <p className="empty">
                    No stop inside the border matches that name.
                </p>
            ) : null}
            {beyond.length > 0 ? (
                <section className="excluded" aria-labelledby="beyond-title">
                    <h2 id="beyond-title">Outside the border</h2>
                    <p className="muted small">
                        You can start at these stops, but nobody can hide there.
                    </p>
                    <ul className="stop-list">{beyond.map(row)}</ul>
                </section>
            ) : null}
            {edge.length > 0 && !query.trim() && (
                <section className="excluded" aria-labelledby="edge-title">
                    <div className="excluded__head">
                        <h2 id="edge-title" tabIndex={-1}>
                            Zones at the border ({formatCount(edge.length)})
                        </h2>
                        {edge.length > 1 && (
                            <button
                                type="button"
                                className="secondary compact"
                                onClick={() =>
                                    onExclude(
                                        edge.map((s) => s.id),
                                        true,
                                    )
                                }
                            >
                                Exclude all {formatCount(edge.length)}
                            </button>
                        )}
                    </div>
                    <p className="muted small">
                        These stops count because their centers are inside.
                        Their zones may cross the border. Tap a name to check
                        the map.
                    </p>
                    <ul className="stop-list">
                        {edge.slice(0, edgeLimit).map(row)}
                    </ul>
                    {edgeLimit < edge.length && (
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() => setEdgeLimit((n) => n + 20)}
                        >
                            More border zones
                        </button>
                    )}
                </section>
            )}
            <section className="excluded">
                <div className="excluded__head">
                    <h2>
                        Excluded stops{" "}
                        <span className="num">({excluded.length})</span>
                    </h2>
                    {excluded.length > 1 ? (
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() =>
                                onExclude(
                                    excluded.map((stop) => stop.id),
                                    false,
                                )
                            }
                        >
                            Restore all
                        </button>
                    ) : null}
                </div>
                {excluded.length > 0 ? (
                    <>
                        <ul className="stop-list">
                            {excluded.slice(0, excludedLimit).map(row)}
                        </ul>
                        {excludedLimit < excluded.length && (
                            <button
                                type="button"
                                className="secondary compact"
                                onClick={() => setExcludedLimit((n) => n + 20)}
                            >
                                More excluded stops
                            </button>
                        )}
                    </>
                ) : (
                    <p className="muted small">
                        {suggested
                            ? "None. Search to add stops that weren't suggested."
                            : "None. Every stop on a chosen route inside the border is in the game."}
                    </p>
                )}
            </section>
        </div>
    );
}
