import * as Dialog from "@radix-ui/react-dialog";
import { type FormEvent, useId, useState } from "react";

import type { Invite } from "@/live/api";

import { type InviteProblem, parseInviteText } from "./invite";
import { useBackToClose } from "./useBackToClose";

export interface JoinDialogProps {
    open: boolean;
    onClose: () => void;
    onJoin: (invite: Invite) => void;
}

const PROBLEM_TEXT: Record<InviteProblem | "empty", string> = {
    empty: "Paste the team link first.",
    malformed:
        "That isn't a complete team link. Copy the whole link again and paste it here.",
    "other-site":
        "That link is for a different site. Use the link for this game.",
};

export function JoinDialog({ open, onClose, onJoin }: JoinDialogProps) {
    useBackToClose(open, onClose);
    return (
        <Dialog.Root
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose();
            }}
        >
            <Dialog.Portal>
                <Dialog.Overlay className="live-overlay" />
                <Dialog.Content className="live-dialog">
                    {open && <JoinForm onClose={onClose} onJoin={onJoin} />}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function JoinForm({ onClose, onJoin }: Omit<JoinDialogProps, "open">) {
    const [text, setText] = useState("");
    const [problem, setProblem] = useState<keyof typeof PROBLEM_TEXT | null>(
        null,
    );
    const field = useId();

    function submit(event: FormEvent) {
        event.preventDefault();
        if (text.trim() === "") {
            setProblem("empty");
            return;
        }
        const parsed = parseInviteText(text, window.location.origin);
        if (!parsed.ok) {
            setProblem(parsed.problem);
            return;
        }
        setText("");
        onJoin(parsed.invite);
    }

    return (
        <form onSubmit={submit} noValidate>
            <Dialog.Title className="live-dialog-title">
                Join a game
            </Dialog.Title>
            <Dialog.Description className="live-muted">
                Paste the team link your organizer sent. Anyone with the link
                plays for that team, so keep it within your team.
            </Dialog.Description>
            <div className="live-field">
                <label htmlFor={field}>Team link</label>
                <input
                    id={field}
                    className="live-input"
                    value={text}
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={problem !== null}
                    aria-describedby={problem ? `${field}-problem` : undefined}
                    onChange={(event) => {
                        setText(event.target.value);
                        setProblem(null);
                    }}
                />
                {problem && (
                    <p
                        id={`${field}-problem`}
                        className="live-message"
                        data-tone="danger"
                        role="alert"
                    >
                        {PROBLEM_TEXT[problem]}
                    </p>
                )}
            </div>
            <div className="live-dialog-actions">
                <button type="button" className="secondary" onClick={onClose}>
                    Cancel
                </button>
                <button type="submit" className="primary">
                    Open game
                </button>
            </div>
        </form>
    );
}
