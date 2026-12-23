import "@/live/setup.css";
import "./days.css";

import { type PlayDay, playDaySchema } from "@/live/plan";
import { formatDate } from "@/live/setup/draft";
import { parseTime } from "@/live/setup/suggest-request";
import { isRealDate } from "@/live/transit";

/** What the date and time inputs hold. An end of "00:00" is midnight. */
export type DayDraft = { date: string; start: string; end: string };

const DAY_MINUTES = 24 * 60;
const twoDigits = (value: number) => String(value).padStart(2, "0");

function inputTime(minutes: number): string {
    const hour = Math.floor(minutes / 60) % 24;
    return `${twoDigits(hour)}:${twoDigits(minutes % 60)}`;
}

export function draftDay({ date, startMinute, endMinute }: PlayDay): DayDraft {
    return { date, start: inputTime(startMinute), end: inputTime(endMinute) };
}

export function validDay({ date, start, end }: DayDraft): PlayDay | null {
    const endMinute = parseTime(end);
    const parsed = playDaySchema.safeParse({
        date,
        startMinute: parseTime(start),
        endMinute: endMinute === 0 ? DAY_MINUTES : endMinute,
    });
    return parsed.success ? parsed.data : null;
}

function clock(minutes: number): string {
    const hour = Math.floor(minutes / 60);
    const minute = minutes % 60;
    return `${hour % 12 || 12}${minute ? `:${twoDigits(minute)}` : ""} ${hour < 12 ? "AM" : "PM"}`;
}

export function dayHours({ startMinute, endMinute }: PlayDay): string {
    const end = endMinute === DAY_MINUTES ? "midnight" : clock(endMinute);
    return `${clock(startMinute)} – ${end}`;
}

function wrongField(value: DayDraft, min: string, max: string): keyof DayDraft {
    const { date, start } = value;
    if (!isRealDate(date) || date < min || date > max) return "date";
    if (parseTime(start) === null) return "start";
    return validDay(value) ? "date" : "end";
}

export function DayFields({
    value,
    onChange,
    min,
    max,
    index,
    error,
    primary = false,
}: {
    value: DayDraft;
    onChange: (value: DayDraft) => void;
    min: string;
    max: string;
    index: number;
    error?: string;
    primary?: boolean;
}) {
    const id = primary ? "setup-date" : `setup-day-${index}`;
    const dateLabel = primary ? "Game date" : `Day ${index} date`;
    const wrong = error ? wrongField(value, min, max) : undefined;
    const help =
        primary && wrong !== "date"
            ? `${formatDate(value.date, true)} schedule. RTD data covers ${formatDate(min)} to ${formatDate(max)}.`
            : undefined;

    const timeField = (field: "start" | "end") => {
        const label = field === "start" ? "Start time" : "End time";
        return (
            <div className="field">
                <label htmlFor={`${id}-${field}`}>{label}</label>
                <input
                    id={`${id}-${field}`}
                    type="time"
                    value={value[field]}
                    aria-label={
                        primary
                            ? undefined
                            : `Day ${index} ${label.toLowerCase()}`
                    }
                    aria-invalid={wrong === field ? true : undefined}
                    aria-describedby={
                        wrong === field ? `${id}-hours-help` : undefined
                    }
                    onChange={(event) =>
                        onChange({ ...value, [field]: event.target.value })
                    }
                />
            </div>
        );
    };

    return (
        <div className="day-fields">
            <div className="field">
                <label htmlFor={id}>{dateLabel}</label>
                <input
                    id={id}
                    type="date"
                    value={value.date}
                    min={min}
                    max={max}
                    aria-label={primary ? undefined : dateLabel}
                    aria-invalid={wrong === "date" ? true : undefined}
                    aria-describedby={
                        help || wrong === "date" ? `${id}-help` : undefined
                    }
                    onChange={(event) =>
                        onChange({ ...value, date: event.target.value })
                    }
                />
                {wrong === "date" ? (
                    <p id={`${id}-help`} className="error">
                        {error}
                    </p>
                ) : help ? (
                    <p id={`${id}-help`} className="help">
                        {help}
                    </p>
                ) : null}
            </div>
            <div className="day-fields__hours">
                {timeField("start")}
                {timeField("end")}
                {wrong && wrong !== "date" ? (
                    <p id={`${id}-hours-help`} className="error">
                        {error}
                    </p>
                ) : null}
            </div>
        </div>
    );
}
