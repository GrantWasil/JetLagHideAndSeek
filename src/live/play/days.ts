import {
    byDate,
    type DayRef,
    type GamePlan,
    MAX_PLAY_DAYS,
    type PlayDay,
} from "@/live/plan";
import type { TeamView } from "@/live/protocol";
import type { Review } from "@/live/screen";
import { type DayDraft, dayHours, validDay } from "@/live/setup/DayFields";
import { formatDate } from "@/live/setup/draft";
import { parseTime } from "@/live/setup/suggest-request";
import { type Catalog, dateProblem, isRealDate } from "@/live/transit";

import { clockTime } from "./clock";
import { formatCount } from "./stops";

export type DatedView = TeamView & { plan: GamePlan };
type Schedule = Pick<Catalog, "validFrom" | "validTo">;

export function dated(view: TeamView): DatedView | null {
    const { plan } = view;
    return plan ? { ...view, plan } : null;
}

const nameFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
});

export function dayName(date: string): string {
    return nameFormat.format(new Date(`${date}T12:00:00Z`));
}

export function stopCount(count: number): string {
    return `${formatCount(count)} ${count === 1 ? "stop" : "stops"}`;
}

const denverFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
});

function denverTime(at: number): { date: string; minute: number } {
    const parts = Object.fromEntries(
        denverFormat.formatToParts(at).map(({ type, value }) => [type, value]),
    );
    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        minute: Number(parts.hour) * 60 + Number(parts.minute),
    };
}

export function isToday(day: PlayDay, now: number): boolean {
    return denverTime(now).date === day.date;
}

export function outsideHours(day: PlayDay, now: number): string | null {
    const { date, minute } = denverTime(now);
    const inside =
        date === day.date &&
        day.startMinute <= minute &&
        minute < day.endMinute;
    return inside
        ? null
        : `It's ${dayName(date)}, ${clockTime(now)} in Denver, outside this day's hours. You can still start.`;
}

export function removalTime(at: number): string {
    return `${dayName(denverTime(at).date)}, ${clockTime(at)} Denver time`;
}

/** Names the days with hours left when the game is removed. */
export function removalWarning(
    lead: string,
    days: readonly PlayDay[],
    removedAt: number,
): string | undefined {
    const { date, minute } = denverTime(removedAt);
    const late = days
        .filter(
            (day) =>
                day.date > date ||
                (day.date === date && day.endMinute > minute),
        )
        .sort(byDate);
    if (late.length === 0) return undefined;
    const [first] = late;
    const cutShort = first.date === date && first.startMinute < minute;
    const [missed, ...later] = cutShort ? late.slice(1) : late;
    const more = later.length
        ? ` and ${later.length} later ${later.length === 1 ? "day" : "days"}`
        : "";
    const cuts = [
        cutShort && `before play ends on ${dayName(first.date)}`,
        missed && `before play starts on ${dayName(missed.date)}${more}`,
    ].filter(Boolean);
    return `${lead} ${cuts.join(" and ")}. To play then, create a game closer to that day.`;
}

export function storedRemovalWarning(
    { expiresAt }: TeamView,
    days: readonly PlayDay[],
): string | undefined {
    return expiresAt === undefined
        ? undefined
        : removalWarning(
              `This game will be removed ${removalTime(expiresAt)},`,
              days,
              expiresAt,
          );
}

export function dayToStart(
    { days, current }: GamePlan,
    pickedDate: string | undefined,
    now: number,
): DayRef {
    return (
        days.find((day) => day.date === pickedDate) ??
        days.find((day) => isToday(day, now)) ??
        days.find((day) => day.key === current.key) ??
        days[0]
    );
}

const summary = (day: PlayDay, count: number) =>
    `${dayName(day.date)} · ${dayHours(day)} Denver time · ${stopCount(count)}`;

export function startReview({
    day,
    shown,
    now,
    hidingMinutes,
    seekers,
}: {
    day: DayRef;
    shown: DayRef;
    now: number;
    hidingMinutes: number;
    seekers: string;
}): Review {
    const notes = [
        outsideHours(day, now),
        day.key === shown.key
            ? null
            : `Both maps switch from ${dayName(shown.date)} to this day's stops.`,
    ].filter(Boolean);
    return {
        title: "Start hiding?",
        detail: [
            summary(day, day.count),
            `The ${hidingMinutes}-minute countdown starts now for both teams. ${seekers} can ask questions once it ends and you've locked a stop.`,
            notes.join(" "),
        ]
            .filter(Boolean)
            .join("\n\n"),
        confirm: "Start hiding",
    };
}

function addDays(date: string, days: number): string {
    const next = new Date(`${date}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + days);
    return next.toISOString().slice(0, 10);
}

export function nextPlayDay(
    { days }: GamePlan,
    { validFrom, validTo }: Schedule,
): PlayDay {
    const { date: last, startMinute, endMinute } = days[days.length - 1];
    const planned = new Set(days.map((day) => day.date));
    let date = addDays(last, 1);
    if (date < validFrom || date > validTo) {
        date = validFrom;
        while (planned.has(date)) date = addDays(date, 1);
    }
    return { date, startMinute, endMinute };
}

export function dayError(
    { days }: GamePlan,
    target: DayRef | null,
    draft: DayDraft,
    schedule: Catalog,
): string | undefined {
    const { date, start, end } = draft;
    if (!isRealDate(date)) return "Choose a date.";
    if (dateProblem(schedule, date))
        return `The RTD schedule here covers ${formatDate(schedule.validFrom)} to ${formatDate(schedule.validTo)}. Choose a date in that range.`;
    if (days.some((day) => day.date === date && day.date !== target?.date))
        return `${dayName(date)} is already planned. Change that day instead.`;
    if (parseTime(start) === null) return "Choose a start time.";
    if (parseTime(end) === null) return "Choose an end time.";
    return validDay(draft)
        ? undefined
        : "The end time must be after the start time.";
}

export const PLAN_FULL = `A game can have up to ${MAX_PLAY_DAYS} days. Remove one before you add another.`;

export function changedElsewhere(
    { days }: GamePlan,
    target: DayRef | null,
): string | null {
    if (!target) return days.length >= MAX_PLAY_DAYS ? PLAN_FULL : null;
    const latest = days.find((day) => day.date === target.date);
    if (latest?.key === target.key) return null;
    return `Another phone ${latest ? "changed" : "removed"} ${dayName(target.date)}. Close this and check the latest days.`;
}

function newMap(
    { phase, plan }: DatedView,
    days: (PlayDay & { key?: string })[],
): string {
    const [first] = days.sort(byDate);
    return phase === "lobby" && first.key !== plan.current.key
        ? ` Both maps show ${dayName(first.date)} until the round starts.`
        : "";
}

const roundKeeps = (round: number) =>
    `Round ${round} keeps its own day, stops and time. This applies from round ${round + 1}.`;

export function saveReview(
    view: DatedView,
    target: DayRef | null,
    day: PlayDay,
    count: number,
): Review {
    const { phase, roundNumber, plan } = view;
    const name = dayName(day.date);
    const others = plan.days.filter((other) => other.key !== target?.key);
    const effect =
        phase === "lobby"
            ? `The hiding team can pick it when they start round ${roundNumber}.${newMap(view, [...others, day])}`
            : roundKeeps(roundNumber);
    const before =
        target && `Before: ${dayName(target.date)} · ${dayHours(target)}`;
    return {
        title: !target
            ? `Add ${name}?`
            : target.date === day.date
              ? `Change ${name}?`
              : `Replace ${dayName(target.date)} with ${name}?`,
        detail: [summary(day, count), before, effect]
            .filter(Boolean)
            .join("\n\n"),
        warning: storedRemovalWarning(view, [day]),
        confirm: target ? "Save change" : "Add day",
    };
}

export function removeReview(view: DatedView, day: DayRef): Review {
    const { phase, roundNumber, plan } = view;
    const others = plan.days.filter((other) => other.key !== day.key);
    const effect =
        phase === "lobby"
            ? `Round ${roundNumber} can't use it.${newMap(view, others)}`
            : roundKeeps(roundNumber);
    return {
        title: `Remove ${dayName(day.date)}?`,
        detail: [summary(day, day.count), effect].join("\n\n"),
        confirm: "Remove day",
    };
}
