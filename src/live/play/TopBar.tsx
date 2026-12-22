import { Users } from "lucide-react";

import type { TeamView } from "@/live/protocol";

import { roundClock } from "./clock";
import { teamName } from "./teams";

export function TopBar({
    view,
    now,
    hidingMinutes,
    onTeam,
}: {
    view: TeamView;
    now: number;
    hidingMinutes: number;
    onTeam: () => void;
}) {
    const clock = roundClock(view, now, hidingMinutes);
    const role = view.role === "hider" ? "Hiding" : "Seeking";
    return (
        <header className="play-top">
            <div className="play-top__who">
                <h1>
                    {teamName(view.team)} · {role}
                </h1>
                <p className="num">Round {view.roundNumber}</p>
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
