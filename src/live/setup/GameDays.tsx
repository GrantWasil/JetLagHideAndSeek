import { CalendarPlus } from "lucide-react";

import { MAX_PLAY_DAYS } from "@/live/plan";
import { DayFields } from "@/live/setup/DayFields";
import { denverToday, formatDate } from "@/live/setup/draft";
import {
    addDays,
    type FieldProblem,
    type GameAction,
    gameDays,
    type GameDraft,
} from "@/live/setup/game-draft";
import { type Catalog, dateProblem } from "@/live/transit";

const GAME_LIFETIME_DAYS = 21;

function LifetimeNote({
    catalog,
    dates,
}: {
    catalog: Catalog;
    dates: string[];
}) {
    const removed = addDays(denverToday(catalog.timezone), GAME_LIFETIME_DAYS);
    const late = dates
        .filter((date) => !dateProblem(catalog, date) && date >= removed)
        .sort();
    if (!late.length) return null;
    return (
        <p className="notice" role="status">
            A game you create today is removed on {formatDate(removed)}. To play
            on {formatDate(late[0])}
            {late.length > 1 ? " or later" : ""}, create it closer to that day.
        </p>
    );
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
            <LifetimeNote
                catalog={catalog}
                dates={gameDays(game).map(({ date }) => date)}
            />
            <p className="help">
                Dates and Denver times set which RTD service to check. You can
                play outside them. The game is removed {GAME_LIFETIME_DAYS} days
                after you create it.
            </p>
        </div>
    );
}
