import { ChevronLeft, Users } from "lucide-react";

import type { TeamView } from "@/live/protocol";

import { roundClock } from "./clock";
import { dayName } from "./days";
import { teamName } from "./teams";

export function TopBar({
    view,
    now,
    hidingMinutes,
    onTeam,
    onGames,
}: {
    view: TeamView;
    now: number;
    hidingMinutes: number;
    onTeam: () => void;
    onGames: (() => void) | undefined;
}) {
    const clock = roundClock(view, now, hidingMinutes);
    const role = view.role === "hider" ? "Hiding" : "Seeking";
    const lobby = view.phase === "lobby";
    const day =
        lobby && view.plan?.days.length === 1 ? undefined : view.plan?.current;
    return (
        <header
            className="play-top"
            data-games={onGames ? "" : undefined}
            data-named={view.publicName ? "" : undefined}
        >
            {onGames ? (
                <button
                    type="button"
                    className="secondary play-top__games"
                    onClick={onGames}
                >
                    <ChevronLeft aria-hidden size={18} />
                    <span>Games</span>
                </button>
            ) : null}
            <div className="play-top__who">
                <h1>
                    {teamName(view.team)}
                    <span className="play-top__dot"> · </span>
                    <span className="play-top__role">{role}</span>
                </h1>
                <p className="play-top__game num">
                    {view.publicName ? (
                        <strong>{view.publicName}</strong>
                    ) : null}
                    <span>Round {view.roundNumber}</span>
                    {day ? (
                        <span>
                            {lobby ? "Map " : null}
                            {dayName(day.date)}
                        </span>
                    ) : null}
                </p>
            </div>
            <div
                className="play-top__clock"
                data-late={clock.late ? "" : undefined}
                role="timer"
                aria-label={`${clock.label} ${clock.value}`}
            >
                <span className="play-top__label">{clock.label}</span>
                <span className="play-top__time num">{clock.value}</span>
            </div>
            <button
                type="button"
                className="secondary play-top__team"
                onClick={onTeam}
                aria-label={`${teamName(view.team)}: teammates, alerts and invite`}
            >
                <Users aria-hidden size={18} />
                <span>Team</span>
            </button>
        </header>
    );
}
