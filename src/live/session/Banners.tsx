import { RefreshCw, X } from "lucide-react";
import { useState } from "react";

import type { Link, Notice } from "@/live/session";

export interface BannersProps {
    link: Link;
    syncedAt: number | null;
    notice?: Notice;
    saving: boolean;
    onRetry: () => void;
    onDismissNotice: () => void;
}

const CLOCK = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    hour: "numeric",
    minute: "2-digit",
});

function connectionText(link: Link, syncedAt: number | null): string | null {
    const asOf =
        syncedAt === null
            ? ""
            : ` Showing the game as of ${CLOCK.format(syncedAt)}.`;
    switch (link) {
        case "offline":
            return `You're offline.${asOf} Actions are paused until you reconnect.`;
        case "unreachable":
            return `Can't reach the game.${asOf} Trying again automatically.`;
        case "checking":
            return "Checking for updates…";
        case "online":
            return null;
    }
}

export function Banners(props: BannersProps) {
    const [hidden, setHidden] = useState<{ link?: Link; storage?: boolean }>(
        {},
    );
    const connection = connectionText(props.link, props.syncedAt);
    const showConnection = connection !== null && hidden.link !== props.link;
    const retry = props.link === "offline" || props.link === "unreachable";

    return (
        <div className="live-banners">
            {showConnection && (
                <div
                    className="live-banner"
                    data-tone={
                        props.link === "checking" ? "neutral" : "warning"
                    }
                    role="status"
                >
                    <p>{connection}</p>
                    {retry && (
                        <button
                            type="button"
                            className="secondary"
                            onClick={props.onRetry}
                        >
                            <RefreshCw size={16} aria-hidden />
                            Retry
                        </button>
                    )}
                    {props.link !== "checking" && (
                        <Dismiss
                            label="Hide connection message"
                            onClick={() =>
                                setHidden((h) => ({ ...h, link: props.link }))
                            }
                        />
                    )}
                </div>
            )}
            {props.notice && (
                <div className="live-banner" data-tone="info" role="status">
                    <p>{props.notice.text}</p>
                    <Dismiss
                        label="Dismiss update"
                        onClick={props.onDismissNotice}
                    />
                </div>
            )}
            {!props.saving && !hidden.storage && (
                <div className="live-banner" data-tone="warning" role="status">
                    <p>
                        This browser isn&apos;t saving the game on this phone.
                        Keep your team link so you can come back.
                    </p>
                    <Dismiss
                        label="Hide storage message"
                        onClick={() =>
                            setHidden((h) => ({ ...h, storage: true }))
                        }
                    />
                </div>
            )}
        </div>
    );
}

function Dismiss({ label, onClick }: { label: string; onClick: () => void }) {
    return (
        <button
            type="button"
            className="icon-button"
            aria-label={label}
            onClick={onClick}
        >
            <X size={18} aria-hidden />
        </button>
    );
}
