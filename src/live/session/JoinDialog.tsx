import * as Dialog from "@radix-ui/react-dialog";
import {
    type FormEvent,
    type ReactNode,
    useEffect,
    useId,
    useRef,
    useState,
} from "react";

import type { Invite } from "@/live/api";
import { type Listing, listingId } from "@/live/directory";

import { type InviteProblem, parseInviteText } from "./invite";
import { useBackToClose } from "./useBackToClose";

export interface JoinDialogProps {
    open: boolean;
    /** The listed game the player tapped. Only its own link opens it. */
    expected?: Listing;
    onClose: () => void;
    onJoin: (invite: Invite) => void;
}

type Problem = InviteProblem | "empty" | "other-game" | "unchecked";

function problemText(problem: Problem, game: ReactNode): ReactNode {
    switch (problem) {
        case "empty":
            return "Paste the team link first.";
        case "malformed":
            return "That isn't a complete team link. Copy the whole link again and paste it here.";
        case "other-site":
            return "That link is for a different site. Use the link for this game.";
        case "other-game":
            return (
                <>
                    That link is for a different game, so nothing opened. Paste
                    the link for {game}, or cancel and tap Join game to open
                    this one.
                </>
            );
        case "unchecked":
            return "This browser can't check which game that link opens. Cancel and tap Join game to open it.";
    }
}

async function mismatch(
    invite: Invite,
    expected: Listing,
): Promise<Problem | null> {
    try {
        return (await listingId(invite.gameId)) === expected.listingId
            ? null
            : "other-game";
    } catch {
        return "unchecked";
    }
}

export function JoinDialog({
    open,
    expected,
    onClose,
    onJoin,
}: JoinDialogProps) {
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
                    {open && (
                        <JoinForm
                            expected={expected}
                            onClose={onClose}
                            onJoin={onJoin}
                        />
                    )}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function JoinForm({
    expected,
    onClose,
    onJoin,
}: Omit<JoinDialogProps, "open">) {
    const [text, setText] = useState("");
    const [problem, setProblem] = useState<Problem | null>(null);
    const latest = useRef(0);
    const field = useId();
    const game = expected && <bdi className="games-name">{expected.name}</bdi>;

    useEffect(
        () => () => {
            latest.current = -1;
        },
        [],
    );

    async function submit(event: FormEvent) {
        event.preventDefault();
        const mine = ++latest.current;
        if (text.trim() === "") {
            setProblem("empty");
            return;
        }
        const parsed = parseInviteText(text, window.location.origin);
        if (!parsed.ok) {
            setProblem(parsed.problem);
            return;
        }
        if (expected) {
            const wrong = await mismatch(parsed.invite, expected);
            if (latest.current !== mine) return;
            if (wrong) {
                setProblem(wrong);
                return;
            }
        }
        setText("");
        onJoin(parsed.invite);
    }

    return (
        <form onSubmit={submit} noValidate>
            <Dialog.Title className="live-dialog-title">
                Join {game ?? "a game"}
            </Dialog.Title>
            <Dialog.Description className="live-muted">
                Paste the team link your organizer sent
                {expected && " for this game"}. Anyone with the link plays for
                that team, so keep it within your team.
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
                        latest.current++;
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
                        {problemText(problem, game)}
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
