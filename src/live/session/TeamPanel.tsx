import * as Dialog from "@radix-ui/react-dialog";
import { Bell, BellOff, LogOut, X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { teamName } from "@/live/play/teams";
import { nicknameSchema, type TeamView } from "@/live/protocol";

import { ShareLink } from "./ShareLink";
import type { AlertState } from "./useAlerts";
import { useBackToClose } from "./useBackToClose";

export interface TeamPanelProps {
    open: boolean;
    onClose: () => void;
    view: TeamView;
    link: string;
    name: string | undefined;
    onName: (name: string | undefined) => void;
    alerts: AlertState;
    onAlerts: (on: boolean) => void;
    onGames: () => void;
    onJoinOther: () => void;
    onLeave: () => void;
}

const ALERT_TEXT: Record<AlertState, string> = {
    "no-key":
        "Alerts aren't set up on this game server. New questions and answers still show here while the game is open.",
    unsupported:
        "This browser can't show game alerts. Keep the game open to see new questions and answers.",
    "needs-install":
        "On iPhone or iPad, alerts work from the Home Screen app. Tap Share, choose Add to Home Screen, open the game from that icon, then paste your team link.",
    denied: "Alerts are blocked in this browser's settings. New questions and answers still show here while the game is open.",
    off: "Get an alert on this phone when the other team asks or answers. Alerts never include the question or answer.",
    on: "Alerts are on for this phone in this game.",
    error: "Alerts couldn't be changed. Check your connection and try again.",
    working: "Checking alerts…",
};

export function TeamPanel(props: TeamPanelProps) {
    const { open, onClose, view } = props;
    useBackToClose(open, onClose);
    const team = teamName(view.team);
    const role = view.role === "hider" ? "Hiding" : "Seeking";

    return (
        <Dialog.Root
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose();
            }}
        >
            <Dialog.Portal>
                <Dialog.Overlay className="live-overlay" />
                <Dialog.Content className="live-dialog live-sheet">
                    <div className="live-sheet-head">
                        <div>
                            <Dialog.Title className="live-dialog-title">
                                {team} · {role}
                            </Dialog.Title>
                            <Dialog.Description className="live-muted">
                                {view.publicName && (
                                    <>
                                        <bdi className="games-name">
                                            {view.publicName}
                                        </bdi>{" "}
                                        ·{" "}
                                    </>
                                )}
                                Round {view.roundNumber}
                            </Dialog.Description>
                        </div>
                        <Dialog.Close asChild>
                            <button
                                type="button"
                                className="icon-button"
                                aria-label="Close team panel"
                            >
                                <X size={20} aria-hidden />
                            </button>
                        </Dialog.Close>
                    </div>
                    <div className="live-sheet-body">
                        <NameField name={props.name} onName={props.onName} />
                        <section
                            className="live-section"
                            aria-labelledby="live-invite-heading"
                        >
                            <h3 id="live-invite-heading">{team} invite</h3>
                            <p className="live-muted">
                                Anyone with this link can act for {team}. Send
                                it only to your teammates.
                            </p>
                            <ShareLink url={props.link} team={team} />
                        </section>
                        <section
                            className="live-section"
                            aria-labelledby="live-alerts-heading"
                        >
                            <h3 id="live-alerts-heading">Alerts</h3>
                            <p className="live-muted" role="status">
                                {ALERT_TEXT[props.alerts]}
                            </p>
                            {(props.alerts === "off" ||
                                props.alerts === "error") && (
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => props.onAlerts(true)}
                                >
                                    <Bell size={18} aria-hidden />
                                    Turn on alerts
                                </button>
                            )}
                            {props.alerts === "on" && (
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => props.onAlerts(false)}
                                >
                                    <BellOff size={18} aria-hidden />
                                    Turn off alerts
                                </button>
                            )}
                        </section>
                        <section
                            className="live-section"
                            aria-labelledby="live-device-heading"
                        >
                            <h3 id="live-device-heading">Other phones</h3>
                            <p className="live-muted">
                                Open your team link on each phone. In the Home
                                Screen app, tap Join game and paste the link.
                            </p>
                        </section>
                        <section
                            className="live-section"
                            aria-labelledby="live-games-heading"
                        >
                            <h3 id="live-games-heading">Other games</h3>
                            <p className="live-muted">
                                This phone keeps this game and its alerts when
                                you open another one.
                            </p>
                            <div className="live-row">
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={props.onGames}
                                >
                                    Back to games
                                </button>
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={props.onJoinOther}
                                >
                                    Join a game
                                </button>
                                <button
                                    type="button"
                                    className="secondary live-danger"
                                    onClick={props.onLeave}
                                >
                                    <LogOut size={18} aria-hidden />
                                    Leave on this phone
                                </button>
                            </div>
                            <p className="live-muted">
                                Leaving forgets the link and turns off alerts on
                                this phone. The game keeps going for everyone
                                else.
                            </p>
                        </section>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function NameField({
    name,
    onName,
}: {
    name: string | undefined;
    onName: (name: string | undefined) => void;
}) {
    const [draft, setDraft] = useState(name ?? "");
    const [message, setMessage] = useState<{
        error: boolean;
        text: string;
    } | null>(null);
    const field = useId();

    function submit(event: FormEvent) {
        event.preventDefault();
        if (draft.trim() === "") {
            onName(undefined);
            setDraft("");
            setMessage({ error: false, text: "Name removed." });
            return;
        }
        const parsed = nicknameSchema.safeParse(draft);
        if (!parsed.success) {
            setMessage({
                error: true,
                text: "Use up to 24 letters, numbers or symbols on one line.",
            });
            return;
        }
        onName(parsed.data);
        setDraft(parsed.data);
        setMessage({ error: false, text: "Saved on this phone." });
    }

    return (
        <form
            className="live-section"
            onSubmit={submit}
            aria-labelledby={`${field}-heading`}
        >
            <h3 id={`${field}-heading`}>Your name</h3>
            <label htmlFor={field} className="live-muted">
                Optional. Both teams see it next to actions you confirm. It
                isn&apos;t a login.
            </label>
            <div className="live-row">
                <input
                    id={field}
                    className="live-input"
                    value={draft}
                    maxLength={40}
                    autoComplete="nickname"
                    aria-invalid={message?.error === true}
                    aria-describedby={`${field}-message`}
                    onChange={(event) => {
                        setDraft(event.target.value);
                        setMessage(null);
                    }}
                />
                <button type="submit" className="secondary">
                    Save
                </button>
            </div>
            <p
                id={`${field}-message`}
                className="live-share-status"
                data-tone={message?.error ? "danger" : "success"}
                role="status"
            >
                {message?.text}
            </p>
        </form>
    );
}
