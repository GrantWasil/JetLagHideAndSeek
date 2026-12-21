import { useEffect, useRef, useState } from "react";

import type { CreateRequest } from "@/live/api";
import type { TeamId } from "@/live/protocol";

import { inviteLink, teamInvites } from "./invite";
import { Page } from "./Page";
import { ShareLink } from "./ShareLink";
import { teamName } from "./view";

export interface HandoffProps {
    request: CreateRequest;
    saving: boolean;
    onOpen: (team: TeamId) => void;
}

const TEAMS: { team: TeamId; role: string }[] = [
    { team: "a", role: "hides first" },
    { team: "b", role: "seeks first" },
];

const other = (team: TeamId): TeamId => (team === "a" ? "b" : "a");

export function Handoff({ request, saving, onOpen }: HandoffProps) {
    const invites = teamInvites(request);
    const [shared, setShared] = useState<Record<TeamId, boolean>>({
        a: false,
        b: false,
    });
    const [pending, setPending] = useState<TeamId | null>(null);
    const choice = useRef<HTMLElement>(null);

    useEffect(() => {
        if (pending) choice.current?.scrollIntoView({ block: "nearest" });
    }, [pending]);

    function open(team: TeamId) {
        if (shared[other(team)] || pending === team) onOpen(team);
        else setPending(team);
    }

    return (
        <Page title="Send each team its link">
            <p>
                Anyone with a link can play for that team. Share each link
                privately with everyone on that team.
            </p>
            {!saving && (
                <p className="live-message" data-tone="warning">
                    This browser isn&apos;t saving data, so these links
                    disappear if you close this page. Share both now.
                </p>
            )}
            {TEAMS.map(({ team, role }) => (
                <section
                    key={team}
                    className="live-section live-team"
                    aria-labelledby={`live-handoff-${team}`}
                >
                    <h2 id={`live-handoff-${team}`}>
                        {teamName(team)} · {role}
                    </h2>
                    <ShareLink
                        url={inviteLink(window.location.origin, invites[team])}
                        team={teamName(team)}
                        onShared={() => {
                            setShared((current) => ({
                                ...current,
                                [team]: true,
                            }));
                            setPending((current) =>
                                current === other(team) ? null : current,
                            );
                        }}
                    />
                </section>
            ))}
            <section
                ref={choice}
                className="live-section"
                aria-labelledby="live-handoff-open"
            >
                <h2 id="live-handoff-open">Which team are you on?</h2>
                <p className="live-muted">
                    After you join, this phone keeps only your team&apos;s link.
                </p>
                {pending && (
                    <p
                        className="live-message"
                        data-tone="warning"
                        role="alert"
                    >
                        Save {teamName(other(pending))}&apos;s link first. If
                        everyone loses it, you&apos;ll need a new game.
                    </p>
                )}
                <div className="live-page-actions">
                    {TEAMS.map(({ team }) => (
                        <button
                            key={team}
                            type="button"
                            className={
                                pending === team
                                    ? "secondary live-danger"
                                    : "secondary"
                            }
                            onClick={() => open(team)}
                        >
                            {pending === team
                                ? `Open ${teamName(team)} anyway`
                                : `I'm on ${teamName(team)}`}
                        </button>
                    ))}
                </div>
            </section>
        </Page>
    );
}
