import type { PlayDay } from "@/live/plan";
import type {
    LineService,
    ReachSample,
    StopService,
} from "@/live/setup/service";
import {
    countReached,
    frequencyBand,
    frequencyBands,
    leastFrequentByStop,
    reachBand,
    reachBands,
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
    samples: readonly ReachSample[],
    oneTime: boolean,
): ReachGroup[] {
    const reached = countReached(samples);
    const hits = (stop: TransitStop) => reached.get(stop.id) ?? 0;
    const sorted = [...stops].sort((a, b) => hits(b) - hits(a));
    return reachBands.flatMap(({ label, color }) => {
        const title = (oneTime ? AT_ONE_TIME : ACROSS_TIMES)[label];
        const items = sorted.filter(
            (stop) => reachBand(hits(stop), samples.length).label === label,
        );
        return title && items.length > 0
            ? [{ label, title, color, items }]
            : [];
    });
}

const SAMPLE_STEP_MINUTES = 5;

export function describeSamples(
    samples: readonly ReachSample[],
    day: PlayDay,
    hidingMinutes: number,
): string {
    const even = samples.every(
        ({ departureMinutes }, i) =>
            i === 0 ||
            departureMinutes - samples[i - 1].departureMinutes ===
                SAMPLE_STEP_MINUTES,
    );
    const spacing =
        samples.length === 1
            ? "1 departure"
            : even
              ? `${samples.length} departures, ${SAMPLE_STEP_MINUTES} min apart`
              : `${samples.length} departures spread over ${formatHours(day)}`;
    return `${spacing}. Each gets the full ${hidingMinutes} min.`;
}

/** Lists the shorter side, the departures that reach the stop or the rest. */
export function reachTimes(
    samples: readonly ReachSample[],
    stopId: string,
): string {
    const reached: string[] = [];
    const missed: string[] = [];
    for (const { departureMinutes, reachedIds } of samples)
        (reachedIds.includes(stopId) ? reached : missed).push(
            formatTime(departureMinutes),
        );
    if (missed.length === 0) return "In reach at every departure we tried.";
    if (reached.length === 0)
        return "Out of reach at every departure we tried.";
    return reached.length <= missed.length
        ? `In reach only when leaving at ${reached.join(", ")}.`
        : `Out of reach when leaving at ${missed.join(", ")}.`;
}
