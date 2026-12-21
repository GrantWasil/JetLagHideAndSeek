import { Copy, Link2, Share2 } from "lucide-react";
import { useId, useState } from "react";

export interface ShareLinkProps {
    url: string;
    team: string;
    onShared?: () => void;
}

type Status = { tone: "success" | "warning"; text: string };

export function ShareLink({ url, team, onShared }: ShareLinkProps) {
    const [status, setStatus] = useState<Status | null>(null);
    const [shown, setShown] = useState(false);
    const field = useId();
    const canShare =
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function";

    const reveal = (text: string) => {
        setShown(true);
        setStatus({ tone: "warning", text });
    };

    async function share() {
        try {
            await navigator.share({
                title: `${team} invite`,
                text: `Your ${team} invite for Denver Hide & Seek. Anyone with this link plays for ${team}.`,
                url,
            });
            setStatus({ tone: "success", text: "Shared." });
            onShared?.();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                return;
            }
            reveal("Sharing didn't work. Select the link below and copy it.");
        }
    }

    async function copy() {
        try {
            await navigator.clipboard.writeText(url);
            setStatus({ tone: "success", text: "Copied." });
            onShared?.();
        } catch {
            reveal(
                "This browser didn't copy it. Select the link below and copy it.",
            );
        }
    }

    return (
        <div className="live-share">
            <div className="live-share-actions">
                {canShare && (
                    <button type="button" className="primary" onClick={share}>
                        <Share2 size={18} aria-hidden />
                        Share {team} link
                    </button>
                )}
                <button
                    type="button"
                    className={canShare ? "secondary" : "primary"}
                    onClick={copy}
                >
                    <Copy size={18} aria-hidden />
                    Copy link
                </button>
                {!shown && (
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            setShown(true);
                            onShared?.();
                        }}
                    >
                        <Link2 size={18} aria-hidden />
                        Show link
                    </button>
                )}
            </div>
            <p
                className="live-share-status"
                role="status"
                data-tone={status?.tone}
            >
                {status?.text}
            </p>
            {shown && (
                <div className="live-field">
                    <label htmlFor={field}>{team} link</label>
                    <input
                        id={field}
                        className="live-link-input"
                        readOnly
                        value={url}
                        onFocus={(event) => event.currentTarget.select()}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                    />
                </div>
            )}
        </div>
    );
}
