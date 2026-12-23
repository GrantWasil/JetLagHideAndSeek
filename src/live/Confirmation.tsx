import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef } from "react";

import type { Dialog } from "@/live/session/confirm";
import { useBackToClose } from "@/live/session/useBackToClose";

export interface ConfirmationProps {
    dialog: Dialog | null;
    offline: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

export function Confirmation({
    dialog,
    offline,
    onConfirm,
    onCancel,
}: ConfirmationProps) {
    const back = useRef<HTMLButtonElement>(null);
    const opener = useRef<Element>(null);
    useBackToClose(dialog !== null, onCancel);
    const stage = dialog?.stage;
    const sending = stage === "sending";
    const canSend = stage === "review" || stage === "retry";

    useEffect(() => {
        if (stage === "failed" || stage === "retry") back.current?.focus();
    }, [stage]);

    return (
        <AlertDialog.Root
            open={dialog !== null}
            onOpenChange={(open) => {
                if (!open) onCancel();
            }}
        >
            <AlertDialog.Portal>
                <AlertDialog.Overlay className="live-overlay" />
                <AlertDialog.Content
                    className="live-dialog live-confirm"
                    aria-busy={sending}
                    onOpenAutoFocus={() => {
                        opener.current = document.activeElement;
                    }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        if (opener.current instanceof HTMLElement)
                            opener.current.focus({ preventScroll: true });
                    }}
                    onEscapeKeyDown={(event) => {
                        if (sending) event.preventDefault();
                    }}
                >
                    {dialog && (
                        <>
                            <AlertDialog.Title className="live-dialog-title">
                                {dialog.review.title}
                            </AlertDialog.Title>
                            <AlertDialog.Description asChild>
                                <div className="live-confirm-body" tabIndex={0}>
                                    {dialog.review.warning && (
                                        <p
                                            className="live-message"
                                            data-tone="warning"
                                        >
                                            {dialog.review.warning}
                                        </p>
                                    )}
                                    <p className="live-confirm-detail">
                                        {dialog.review.detail}
                                    </p>
                                </div>
                            </AlertDialog.Description>
                            {(dialog.stage === "retry" ||
                                dialog.stage === "failed") && (
                                <p
                                    className="live-message"
                                    data-tone={
                                        dialog.stage === "failed"
                                            ? "danger"
                                            : "warning"
                                    }
                                    role="alert"
                                >
                                    {dialog.message}
                                </p>
                            )}
                            {canSend && offline && (
                                <p className="live-message" data-tone="warning">
                                    You&apos;re offline. Reconnect to send.
                                </p>
                            )}
                            <p className="sr-only" role="status">
                                {sending ? "Sending…" : ""}
                            </p>
                            <div className="live-dialog-actions">
                                <AlertDialog.Cancel asChild>
                                    <button
                                        ref={back}
                                        type="button"
                                        className="secondary"
                                        disabled={sending}
                                    >
                                        {canSend || sending ? "Cancel" : "Back"}
                                    </button>
                                </AlertDialog.Cancel>
                                {(canSend || sending) && (
                                    <button
                                        type="button"
                                        className="primary"
                                        disabled={!canSend || offline}
                                        onClick={onConfirm}
                                    >
                                        {sending ? (
                                            <>
                                                <LoaderCircle
                                                    className="spin"
                                                    size={18}
                                                    aria-hidden
                                                />
                                                Sending
                                            </>
                                        ) : dialog.stage === "retry" ? (
                                            "Try again"
                                        ) : (
                                            dialog.review.confirm
                                        )}
                                    </button>
                                )}
                            </div>
                        </>
                    )}
                </AlertDialog.Content>
            </AlertDialog.Portal>
        </AlertDialog.Root>
    );
}
