import { CalendarPlus } from "lucide-react";

import { MAX_PLAY_DAYS } from "@/live/plan";
import { removalTime, removalWarning } from "@/live/play/days";
import { GAME_LIFETIME_DAYS, GAME_LIFETIME_MS } from "@/live/protocol";
import { type DayDraft, DayFields, validDay } from "@/live/setup/DayFields";
import { formatDate } from "@/live/setup/draft";
import {
    addDays,
    type FieldProblem,
    type GameAction,
    gameDays,
    type GameDraft,
} from "@/live/setup/game-draft";
import { type Catalog, dateProblem } from "@/live/transit";

function LifetimeNote({
    catalog,
    drafts,
}: {
    catalog: Catalog;
    drafts: DayDraft[];
}) {
    const removedAt = Date.now() + GAME_LIFETIME_MS;
    const days = drafts.flatMap((draft) => {
        const day = validDay(draft);
        return day && !dateProblem(catalog, day.date) ? [day] : [];
    });
    const warning = removalWarning(
        `A game created now is removed about ${removalTime(removedAt)},`,
        days,
        removedAt,
    );
    return warning ? (
        <p className="notice" role="status">
            {warning}
        </p>
    ) : null;
}

export function GameDays({
    catalog,
    game,
    problems,
    dispatch,
    onReviewAgain,
}: {
    catalog: Catalog;
    game: GameDraft;
    problems: readonly FieldProblem[];
    dispatch: (action: GameAction) => void;
    onReviewAgain: () => void;
}) {
    const { laterDays, approval, setup } = game;
    const [first] = gameDays(game);
    const errorOn = (day: number) =>
        problems.find((problem) => problem.day === day)?.text;
    const focusSoon = (id: string) =>
        requestAnimationFrame(() => document.getElementById(id)?.focus());

    return (
        <div className="game-days" id="setup-days">
            <DayFields
                primary
                index={1}
                value={first}
                min={catalog.validFrom}
                max={catalog.validTo}
                error={errorOn(1)}
                onChange={(day) => dispatch({ type: "firstDay", day })}
            />
            {laterDays.map(({ key, day }, i) => (
                <div
                    key={key}
                    className="later-day"
                    role="group"
                    aria-label={`Day ${i + 2}`}
                >
                    <DayFields
                        index={i + 2}
                        value={day}
                        min={addDays(setup.lastValidDate, 1)}
                        max={catalog.validTo}
                        error={errorOn(i + 2)}
                        onChange={(day) =>
                            dispatch({ type: "laterDay", key, day })
                        }
                    />
                    <button
                        type="button"
                        className="later-day__remove"
                        onClick={() => {
                            dispatch({ type: "removeDay", key });
                            focusSoon("setup-add-day");
                        }}
                    >
                        Remove<span className="sr-only"> day {i + 2}</span>
                    </button>
                </div>
            ))}
            {laterDays.length < MAX_PLAY_DAYS - 1 ? (
                <button
                    type="button"
                    className="secondary"
                    id="setup-add-day"
                    onClick={() => {
                        dispatch({ type: "addDay" });
                        focusSoon(`setup-day-${laterDays.length + 2}`);
                    }}
                >
                    <CalendarPlus aria-hidden size={18} />
                    Add another day
                </button>
            ) : (
                <p className="help" id="setup-add-day" tabIndex={-1}>
                    A game can have up to {MAX_PLAY_DAYS} days.
                </p>
            )}
            {approval ? (
                <div className="days-reviewed">
                    <p>You reviewed the stops for each day.</p>
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={onReviewAgain}
                    >
                        Review again
                    </button>
                </div>
            ) : laterDays.length > 0 ? (
                <p className="help">
                    The map and stop count show{" "}
                    {formatDate(setup.lastValidDate)}. You’ll review each other
                    day before you create the game.
                </p>
            ) : null}
            <LifetimeNote catalog={catalog} drafts={gameDays(game)} />
            <p className="help">
                Dates and Denver times set which RTD service to check. You can
                play outside them. The game is removed {GAME_LIFETIME_DAYS} days
                after you create it.
            </p>
        </div>
    );
}
