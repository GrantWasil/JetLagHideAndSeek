import { CalendarPlus, Pencil, Trash2 } from "lucide-react";

import { type DayRef, MAX_PLAY_DAYS } from "@/live/plan";
import { dayHours } from "@/live/setup/DayFields";

import {
    type DatedView,
    dayName,
    isToday,
    PLAN_FULL,
    removalTime,
    stopCount,
    storedRemovalWarning,
} from "./days";

export interface DayActions {
    done: string | null;
    add: () => void;
    change: (day: DayRef) => void;
    remove: (day: DayRef) => void;
}

function RoundDay({ view }: { view: DatedView }) {
    const { days, current } = view.plan;
    const planned = days.find((day) => day.date === current.date);
    return (
        <div className="play-card">
            <p className="play-label">
                Round {view.roundNumber}{" "}
                {view.phase === "finished" ? "used" : "uses"}
            </p>
            <p>
                <strong>{dayName(current.date)}</strong>
                <span className="play-stop__meta num">
                    {" "}
                    {dayHours(current)} · {stopCount(current.count)}
                </span>
            </p>
            {planned?.key === current.key ? null : (
                <p className="play-muted small">
                    {planned
                        ? "This day changed after the round started."
                        : "This day is no longer planned."}{" "}
                    The round keeps its map and stops.
                </p>
            )}
        </div>
    );
}

function RemovalNote({ view }: { view: DatedView }) {
    const { expiresAt, plan } = view;
    if (expiresAt === undefined) return null;
    const warning = storedRemovalWarning(view, plan.days);
    return warning ? (
        <p className="live-message" data-tone="warning">
            {warning}
        </p>
    ) : (
        <p className="play-muted small">
            This game will be removed {removalTime(expiresAt)}. Playing or
            changing days doesn’t add time.
        </p>
    );
}

export function PlayDays({
    view,
    now,
    blocked,
    actions,
}: {
    view: DatedView;
    now: number;
    blocked: string | null;
    actions: DayActions;
}) {
    const { days, current } = view.plan;
    const lobby = view.phase === "lobby";
    const full = days.length >= MAX_PLAY_DAYS ? PLAN_FULL : null;
    const last =
        days.length === 1
            ? "Keep at least one day. Add another before you remove this one."
            : null;
    const why = blocked ?? full ?? last;
    const guard = (reason: string | null, run: () => void) => ({
        "aria-disabled": reason ? true : undefined,
        "aria-describedby": reason ? "play-days-why" : undefined,
        onClick: () => {
            if (!reason) run();
        },
    });
    return (
        <section className="play-section" aria-labelledby="play-days-title">
            <h2 id="play-days-title" tabIndex={-1}>
                Play days
            </h2>
            {lobby ? null : <RoundDay view={view} />}
            <p className="play-muted small">
                Either team can change these.{" "}
                {lobby
                    ? "The hiding team picks one when it starts the round."
                    : `Changes apply from round ${view.roundNumber + 1}.`}
            </p>
            <RemovalNote view={view} />
            <ul className="play-days">
                {days.map((day) => (
                    <li key={day.date}>
                        <p>
                            <strong>{dayName(day.date)}</strong>
                            <span className="play-stop__meta num">
                                {dayHours(day)} · {stopCount(day.count)}
                                {isToday(day, now) ? " · Today" : ""}
                                {lobby && day.key === current.key
                                    ? " · On the map"
                                    : ""}
                            </span>
                        </p>
                        <button
                            id={`play-day-${day.date}`}
                            type="button"
                            className="icon-button"
                            aria-label={`Change ${dayName(day.date)}`}
                            {...guard(blocked, () => actions.change(day))}
                        >
                            <Pencil aria-hidden size={18} />
                        </button>
                        <button
                            type="button"
                            className="icon-button"
                            aria-label={`Remove ${dayName(day.date)}`}
                            {...guard(blocked ?? last, () =>
                                actions.remove(day),
                            )}
                        >
                            <Trash2 aria-hidden size={18} />
                        </button>
                    </li>
                ))}
            </ul>
            {why ? (
                <p className="play-why" id="play-days-why">
                    {why}
                </p>
            ) : null}
            <button
                id="play-day-add"
                type="button"
                className="secondary tinted"
                {...guard(blocked ?? full, actions.add)}
            >
                <CalendarPlus aria-hidden size={18} />
                Add a day
            </button>
            <p className="play-hint" role="status">
                {actions.done}
            </p>
        </section>
    );
}
