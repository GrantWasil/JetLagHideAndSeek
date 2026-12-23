import type { PlayDay } from "@/live/plan";
import { formatCount } from "@/live/setup/draft";
import type { LineService, StopService } from "@/live/setup/service";
import {
    frequencyBand,
    frequencyBands,
    leastFrequentByStop,
    reachBand,
    reachBands,
    type ReachTally,
} from "@/live/setup/service-map";
import type { TransitStop } from "@/live/transit";

const DAY_MINUTES = 24 * 60;

const clock = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
});

export function formatTime(minute: number): string {
    return clock.format(minute * 60_000);
}

export function formatHours({ startMinute, endMinute }: PlayDay): string {
    const short = (minute: number) =>
        minute === DAY_MINUTES
            ? "midnight"
            : formatTime(minute).replace(":00", "");
    return `${short(startMinute)} to ${short(endMinute)}`;
}

/** Rounds up, so a gap never reads shorter than the band it falls in. */
export function formatGap(minutes: number): string {
    const whole = Math.ceil(minutes);
    const [hours, rest] = [Math.floor(whole / 60), whole % 60];
    if (hours === 0) return `${rest} min`;
    return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

const formatTrips = (count: number) =>
    count === 0 ? "No trips" : count === 1 ? "1 trip" : `${count} trips`;

export function lineGap(line: LineService): string {
    return line.typicalMinutes === null
        ? frequencyBand(line).label
        : formatGap(line.typicalMinutes);
}

/** What the typical gap alone hides about the line. */
export function lineCaveat(line: LineService): string | undefined {
    const counts = line.points.map(({ count }) => count);
    const most = Math.max(...counts);
    if (most === 0) return "None in these hours";
    if (line.typicalMinutes === null)
        return `At most ${formatTrips(most)} at a stop`;
    if (counts.includes(0)) return "Some stops have no trips";
    const longest = formatGap(line.longestMinutes);
    return longest === lineGap(line) ? undefined : `Longest wait ${longest}`;
}

export function stopGap({ count, typicalMinutes }: StopService): string {
    return typicalMinutes === null
        ? formatTrips(count)
        : formatGap(typicalMinutes);
}

export type StopRow = { slower: StopService; other?: StopService };

/** Least frequent band first, so a branch with fewer trips leads the list. */
export function stopsByBand(line: LineService) {
    const rows = leastFrequentByStop(line.points).map((slower) => ({
        slower,
        other: line.points.find(
            (point) => point.stopId === slower.stopId && point !== slower,
        ),
    }));
    return frequencyBands
        .map((band) => ({
            ...band,
            items: rows.filter(
                ({ slower }) => frequencyBand(slower).label === band.label,
            ),
        }))
        .filter(({ items }) => items.length > 0)
        .reverse();
}

export function otherWay({ slower, other }: StopRow): string | undefined {
    if (!other) return undefined;
    const gap = stopGap(other);
    return gap === stopGap(slower) ? "Both ways" : `${gap} the other way`;
}

type ReachLabel = (typeof reachBands)[number]["label"];
export type ReachGroup = {
    label: ReachLabel;
    title: string;
    color: string;
    items: TransitStop[];
};

const ACROSS_TIMES: Record<ReachLabel, string> = {
    Every: "Every time",
    Some: "Sometimes",
    None: "Never",
};
const AT_ONE_TIME: Partial<Record<ReachLabel, string>> = {
    Every: "Reached",
    None: "Missed",
};

/** Leaves out empty groups. In each, the stops reached most often come first. */
export function stopsByReach(
    stops: readonly TransitStop[],
    reach: ReachTally,
): ReachGroup[] {
    const { total } = reach;
    const hits = (stop: TransitStop) => reach.hits.get(stop.id) ?? 0;
    const titles = total === 1 ? AT_ONE_TIME : ACROSS_TIMES;
    return reachBands.flatMap(({ label, color }) => {
        const title = titles[label];
        const items = stops
            .filter((stop) => reachBand(hits(stop), total).label === label)
            .sort((a, b) => hits(b) - hits(a));
        return title && items.length > 0
            ? [{ label, title, color, items }]
            : [];
    });
}

export function reachCount(hits: number, total: number): string {
    if (total === 1) return hits > 0 ? "Reached" : "Missed";
    return `${formatCount(hits)} of ${formatCount(total)}`;
}

/** `at` is the departure on show. It comes before the count for the hours. */
export function describeReach(
    hits: number,
    total: number,
    at?: { minute: number; reached: boolean },
): string {
    const overall =
        hits === total
            ? `All ${formatCount(total)} departures reach it.`
            : hits === 0
              ? `None of the ${formatCount(total)} departures reach it.`
              : `${reachCount(hits, total)} departures ${hits === 1 ? "reaches" : "reach"} it.`;
    if (!at) return overall;
    const now = `${at.reached ? "In" : "Out of"} reach leaving at ${formatTime(at.minute)}.`;
    return total === 1 ? now : `${now} ${overall}`;
}

export function describeDepartures(
    { startMinute, endMinute }: PlayDay,
    hidingMinutes: number,
): string {
    const total = endMinute - startMinute;
    const first = formatTime(startMinute);
    return total === 1
        ? `1 departure, at ${first} Denver time. It gets the full ${hidingMinutes} min.`
        : `${formatCount(total)} departures, one each minute from ${first} to ${formatTime(endMinute - 1)} Denver time. Each gets the full ${hidingMinutes} min.`;
}
