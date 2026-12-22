import "./stop-card.css";

import { LoaderCircle, RotateCw, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";

import type { Inspection, MapLine, StopState } from "@/live/inspection";
import { formatCount, HEADING, routeLabel } from "@/live/play/stops";
import { StopGlyph } from "@/live/StopGlyph";
import type { TransitRoute, TransitStop } from "@/live/transit";

const STATE_TEXT: Record<StopState, string> = {
    out: "Left out",
    excluded: "Excluded",
    ruledOut: "Ruled out",
    in: "In the game",
};
const LISTED = ["out", "excluded", "ruledOut", "in"] as const;
const KEY = [
    ["in", "still possible"],
    ["ruledOut", "ruled out"],
    ["out", "left out"],
    ["excluded", "excluded"],
] as const;

function details({ mode, direction, id }: TransitStop, withMode = true) {
    return [
        withMode && (mode === "rail" ? "Rail" : "Bus"),
        mode === "bus" && direction && HEADING[direction],
        `Stop ${id}`,
    ]
        .filter(Boolean)
        .join(" · ");
}

function byState({ stops, stateOf }: MapLine) {
    const groups: Record<StopState, TransitStop[]> = {
        out: [],
        excluded: [],
        ruledOut: [],
        in: [],
    };
    for (const stop of stops) groups[stateOf(stop.id)].push(stop);
    for (const group of Object.values(groups))
        group.sort((a, b) =>
            a.name.localeCompare(b.name, "en", { numeric: true }),
        );
    return groups;
}

function LineDetails({
    line,
    failed,
    selectedId,
    onRetry,
    onPick,
}: {
    line: MapLine;
    failed: boolean;
    selectedId: string;
    onRetry: () => void;
    onPick: (stop: TransitStop) => void;
}) {
    const { route, full, stops } = line;
    const groups = useMemo(() => byState(line), [line]);
    const pickupOnly = useMemo(
        () =>
            new Set(
                full?.stops
                    .filter((stop) => stop.pickupOnly)
                    .map((stop) => stop.id),
            ),
        [full],
    );
    const inGame = groups.in.length + groups.ruledOut.length;
    const total = formatCount(stops.length);
    const key = KEY.filter(
        ([state]) =>
            groups[state].length > 0 &&
            (state !== "in" || groups.ruledOut.length > 0),
    );

    return (
        <>
            <div className="line-summary num" role="status">
                {full ? (
                    <p>
                        <strong>
                            {formatCount(inGame)} of {total}
                        </strong>{" "}
                        stops in the game
                    </p>
                ) : failed ? (
                    <p>
                        Couldn’t load the whole {routeLabel(route)}.{" "}
                        <strong>{formatCount(inGame)}</strong>{" "}
                        {inGame === 1 ? "stop is" : "stops are"} in the game.
                    </p>
                ) : (
                    <p className="line-wait">
                        <LoaderCircle aria-hidden size={16} className="spin" />
                        Loading the whole {routeLabel(route)}…
                    </p>
                )}
                {full ? (
                    <ul className="line-key" aria-label="Marks on this line">
                        {key.map(([state, text]) => (
                            <li key={state}>
                                <StopGlyph mode={route.mode} state={state} />
                                {formatCount(groups[state].length)} {text}
                            </li>
                        ))}
                    </ul>
                ) : null}
            </div>
            {failed ? (
                <button
                    type="button"
                    className="secondary compact"
                    onClick={onRetry}
                >
                    <RotateCw aria-hidden size={16} />
                    Try again
                </button>
            ) : null}
            {full ? (
                <>
                    {inGame < stops.length ? (
                        <p className="line-note">
                            You can still ride the whole line.
                        </p>
                    ) : null}
                    <details className="line-stops" key={route.id}>
                        <summary>See all {total} stops</summary>
                        {LISTED.map((state) =>
                            groups[state].length ? (
                                <section key={state}>
                                    <h3 className="num">
                                        {STATE_TEXT[state]} (
                                        {formatCount(groups[state].length)})
                                    </h3>
                                    <ul aria-label={STATE_TEXT[state]}>
                                        {groups[state].map((stop) => (
                                            <li key={stop.id}>
                                                <button
                                                    type="button"
                                                    aria-pressed={
                                                        stop.id === selectedId
                                                    }
                                                    onClick={() => onPick(stop)}
                                                >
                                                    <StopGlyph
                                                        mode={stop.mode}
                                                        state={state}
                                                    />
                                                    <span>
                                                        {stop.name}{" "}
                                                        <span>
                                                            {details(
                                                                stop,
                                                                false,
                                                            )}
                                                            {pickupOnly.has(
                                                                stop.id,
                                                            ) &&
                                                                ` · Pickup only on ${route.code}`}
                                                        </span>
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            ) : null,
                        )}
                    </details>
                </>
            ) : null}
        </>
    );
}

export function StopCard({
    stop,
    inspection,
    routeById,
    status,
    children,
    onPick,
}: {
    stop: TransitStop;
    inspection: Inspection;
    routeById: ReadonlyMap<string, TransitRoute>;
    status: ReactNode;
    children?: ReactNode;
    onPick: (stop: TransitStop) => void;
}) {
    const { line, failed, retry, toggleLine, dismiss } = inspection;
    const card = useRef<HTMLElement>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const picked = useRef(false);
    const switched = useRef(false);

    useEffect(() => {
        if (!document.activeElement?.closest(".game-map"))
            title.current?.focus({ preventScroll: true });
    }, []);
    useEffect(() => {
        if (!picked.current) card.current?.scrollTo(0, 0);
        picked.current = false;
    }, [stop.id]);
    useEffect(() => {
        if (!line?.full || !switched.current) return;
        switched.current = false;
        card.current
            ?.querySelector(".line-summary")
            ?.scrollIntoView({ block: "nearest" });
    }, [line?.full]);

    return (
        <section
            ref={card}
            className="stop-card"
            aria-label={`Stop: ${stop.name}`}
        >
            <div className="stop-card__head">
                <StopGlyph mode={stop.mode} state={line?.stateOf(stop.id)} />
                <div className="stop-card__text" aria-live="polite">
                    <h2 ref={title} tabIndex={-1}>
                        {stop.name}
                    </h2>
                    {status}
                    <p>{details(stop)}</p>
                </div>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Close stop details"
                    onClick={dismiss}
                >
                    <X aria-hidden size={18} />
                </button>
            </div>
            {children}
            <div className="stop-card__line">
                <div
                    className="line-chips"
                    role="group"
                    aria-label="Lines at this stop"
                >
                    {stop.routeIds.map((id) => {
                        const route = routeById.get(id);
                        return route ? (
                            <button
                                key={id}
                                type="button"
                                className="line-chip num"
                                aria-label={routeLabel(route)}
                                aria-pressed={id === line?.route.id}
                                onClick={() => {
                                    switched.current = true;
                                    toggleLine(id);
                                }}
                            >
                                <span
                                    className="line-chip__color"
                                    style={{
                                        background: route.color
                                            ? `#${route.color}`
                                            : undefined,
                                    }}
                                />
                                {route.code}
                            </button>
                        ) : null;
                    })}
                </div>
                {line ? (
                    <LineDetails
                        line={line}
                        failed={failed}
                        selectedId={stop.id}
                        onRetry={() => {
                            title.current?.focus({ preventScroll: true });
                            retry();
                        }}
                        onPick={(next) => {
                            picked.current = next.id !== stop.id;
                            onPick(next);
                        }}
                    />
                ) : (
                    <p className="line-note">
                        Tap a line to see all of it on the map.
                    </p>
                )}
            </div>
        </section>
    );
}
