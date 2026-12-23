import type { DayRef, GamePlan } from "@/live/plan";
import { dayHours } from "@/live/setup/DayFields";

import { dayName, isToday, outsideHours, stopCount } from "./days";

export function StartDay({
    plan,
    day,
    pickedDate,
    now,
    onPick,
}: {
    plan: GamePlan;
    day: DayRef;
    pickedDate: string | undefined;
    now: number;
    onPick: (date: string) => void;
}) {
    const { days, current } = plan;
    const warning = outsideHours(day, now);
    const label = (item: DayRef) =>
        `${isToday(item, now) ? "Today · " : ""}${dayName(item.date)}`;
    return (
        <div className="play-field">
            {days.length > 1 ? (
                <>
                    <label htmlFor="play-day">Play day</label>
                    <select
                        id="play-day"
                        value={day.date}
                        onChange={(event) => onPick(event.target.value)}
                    >
                        {days.map((item) => (
                            <option key={item.date} value={item.date}>
                                {label(item)} · {dayHours(item)}
                            </option>
                        ))}
                    </select>
                </>
            ) : (
                <>
                    <p className="play-label">Play day</p>
                    <p>
                        <strong>{label(day)}</strong>
                    </p>
                </>
            )}
            <p className="play-muted small num">
                {dayHours(day)} Denver time · {stopCount(day.count)}
            </p>
            {pickedDate && pickedDate !== day.date ? (
                <p className="play-hint is-warning" role="status">
                    {dayName(pickedDate)} was removed. Check the day before you
                    start.
                </p>
            ) : null}
            {warning ? <p className="play-hint is-warning">{warning}</p> : null}
            {day.key === current.key ? null : (
                <p className="play-hint">
                    The map still shows {dayName(current.date)}. Both maps
                    switch when you start.
                </p>
            )}
        </div>
    );
}

export function SeekersDay({
    plan: { days, current },
    hiders,
}: {
    plan: GamePlan;
    hiders: string;
}) {
    return (
        <p className="play-muted small">
            {days.length > 1
                ? `${hiders} picks the day when they start. The map shows ${dayName(current.date)}, ${dayHours(current)}. If they pick another day, the map changes and your trials are cleared.`
                : `Play day: ${dayName(current.date)}, ${dayHours(current)} Denver time.`}
        </p>
    );
}
