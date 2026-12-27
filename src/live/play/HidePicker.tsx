import { LocateFixed } from "lucide-react";
import { useMemo } from "react";

import type { BoardStop } from "@/live/board";

import { type Locating } from "./hooks";
import { formatMiles, type RouteIndex, stopsByDistance } from "./stops";
import { StopLine, StopList, StopSearch } from "./ui";

export function HidePicker({
    stops,
    routes,
    radiusMiles,
    selected,
    overdue,
    locating,
    onLocate,
    onPick,
}: {
    stops: readonly BoardStop[];
    routes: RouteIndex;
    radiusMiles: number;
    selected: BoardStop | undefined;
    overdue: "hiding" | "move" | undefined;
    locating: Locating;
    onLocate: () => void;
    onPick: (stop: BoardStop) => void;
}) {
    const fix = locating.state === "found" ? locating.fix : null;
    const near = useMemo(
        () => (fix ? stopsByDistance(stops, fix, 8) : []),
        [stops, fix],
    );
    return (
        <section className="play-section" aria-labelledby="hide-title">
            <h2 id="hide-title">Choose your hiding stop</h2>
            <p className={overdue ? "play-hint is-warning" : "play-muted"}>
                {overdue === "move"
                    ? "Move time is up. Seeking and scoring resume when you lock your new stop. Tap I'm here when you arrive."
                    : overdue === "hiding"
                      ? "Hiding time is up. Lock your stop now. Seeking starts as soon as you do."
                      : `You can get off elsewhere and run to a listed stop. Tap I'm here when you arrive. Your zone is the ${formatMiles(radiusMiles)} circle around that stop.`}
            </p>
            {selected ? (
                <div className="play-picked" aria-live="polite">
                    <p className="play-label">Selected</p>
                    <StopLine stop={selected} routes={routes} />
                </div>
            ) : null}
            <StopSearch
                stops={stops}
                routes={routes}
                label="Find your hiding stop"
                selectedId={selected?.id ?? ""}
                onPick={onPick}
            />
            <div className="play-inline">
                <button
                    type="button"
                    className="secondary compact"
                    onClick={onLocate}
                    disabled={locating.state === "asking"}
                >
                    <LocateFixed aria-hidden size={16} />
                    {locating.state === "asking"
                        ? "Locating…"
                        : "Stops near me"}
                </button>
                <span className="play-muted small">
                    Your location stays on this phone.
                </span>
            </div>
            {locating.state === "failed" ? (
                <p className="play-hint is-warning">{locating.message}</p>
            ) : null}
            {near.length > 0 ? (
                <StopList
                    stops={near.map((item) => item.stop)}
                    routes={routes}
                    selectedId={selected?.id ?? ""}
                    onPick={onPick}
                    label="Stops near you"
                    extra={(stop) => (
                        <span className="play-stop__meta num">
                            {formatMiles(
                                near.find((item) => item.stop === stop)
                                    ?.miles ?? 0,
                            )}{" "}
                            away
                        </span>
                    )}
                />
            ) : null}
        </section>
    );
}
