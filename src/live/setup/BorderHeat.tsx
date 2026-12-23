import { useMemo } from "react";

import type { PlayDay } from "@/live/plan";
import { formatDate } from "@/live/setup/draft";
import { type HeatStop, heatStops } from "@/live/setup/heat";
import { loadServiceLines } from "@/live/setup/service-map";
import { requestService } from "@/live/setup/service-request";
import { formatHours } from "@/live/setup/service-text";
import { HEAT_RAMP } from "@/live/setup/ServiceHeat";
import { type Load, useLoad } from "@/live/setup/ServiceLoad";
import { type Catalog, dateProblem } from "@/live/transit";

export function useBorderHeat(
    catalog: Catalog,
    day: PlayDay | null,
    active: boolean,
) {
    const covered = active && day && !dateProblem(catalog, day.date);
    const load = useLoad(
        useMemo(() => {
            if (!day || !covered) return null;
            return async (signal: AbortSignal) => {
                const { lines } = await requestService(
                    {
                        ...day,
                        boundary: "all-stops",
                        stopIds: [],
                        hidingMinutes: 0,
                        feedVersion: catalog.feedVersion,
                    },
                    signal,
                );
                const missing = lines.filter((line) =>
                    line.points.some((p) => !catalog.stopIds.has(p.stopId)),
                );
                const shapes = await loadServiceLines(
                    catalog,
                    day.date,
                    missing,
                );
                return heatStops(
                    lines,
                    catalog,
                    { ...day, boundary: "all-stops" },
                    shapes.values(),
                );
            };
        }, [catalog, day, covered]),
    );

    return covered ? load : null;
}

export function BorderHeatKey({
    day,
    load,
}: {
    day: PlayDay | null;
    load: Load<HeatStop[]> | null;
}) {
    if (!day || !load)
        return (
            <p className="border-heat" role="status">
                Choose a day and hours in the RTD schedule.
            </p>
        );
    if (load.status === "loading")
        return (
            <p className="border-heat" role="status">
                Checking RTD pickups…
            </p>
        );
    if (load.status === "failed")
        return (
            <p className="border-heat" role="alert">
                Couldn’t load service.{" "}
                <button
                    type="button"
                    className="foot-link"
                    onClick={load.retry}
                >
                    Try again
                </button>
            </p>
        );
    if (!load.value.length)
        return (
            <p className="border-heat" role="status">
                No scheduled pickups on {formatDate(day.date)}.
            </p>
        );
    return (
        <div className="border-heat num" role="status">
            <p>
                {formatDate(day.date)} · {formatHours(day)}
            </p>
            <div className="border-heat__scale">
                <span>≤1</span>
                <span className="heat-ramp" style={{ background: HEAT_RAMP }} />
                <span>6+/hr</span>
            </div>
            <span className="sr-only">
                Scheduled pickups on the most frequent line in one direction.
                Green means frequent service. Red means infrequent service.
            </span>
        </div>
    );
}
