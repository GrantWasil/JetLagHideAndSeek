import { useState } from "react";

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

    function open(team: TeamId) {
        if (shared[other(team)] || pending === team) onOpen(team);
        else setPending(team);
    }

    return (
        <Page title="Send each team its link">
            <p>
                Each link works like a password: anyone who has it can act for
                that team. Send Team A&apos;s link only to Team A, and Team
                B&apos;s only to Team B.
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
                        onShared={() =>
                            setShared((current) => ({
                                ...current,
                                [team]: true,
                            }))
                        }
                    />
                </section>
            ))}
            <section
                className="live-section"
                aria-labelledby="live-handoff-open"
            >
                <h2 id="live-handoff-open">Which team are you on?</h2>
                <p className="live-muted">
                    This phone keeps only the team you open. The other link
                    won&apos;t be shown here again.
                </p>
                {pending && (
                    <p
                        className="live-message"
                        data-tone="warning"
                        role="alert"
                    >
                        You haven&apos;t shared {teamName(other(pending))}
                        &apos;s link yet. Share it first. If it gets lost,
                        you&apos;ll need to create a new game.
                    </p>
                )}
                <div className="live-page-actions">
                    {TEAMS.map(({ team }) => (
                        <button
                            key={team}
                            type="button"
                            className={
                                pending === team ? "primary" : "secondary"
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
