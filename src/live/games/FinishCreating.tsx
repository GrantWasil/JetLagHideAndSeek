import { useMemo } from "react";

import type { CreateRequest } from "@/live/api";
import type { Review } from "@/live/screen";
import { Page } from "@/live/session/Page";
import type { Catalog } from "@/live/transit";

import { reviewRequest } from "./review";

export interface FinishCreatingProps {
    request: CreateRequest;
    catalog?: Catalog;
    busy: boolean;
    onFinish: (review: Review) => void;
    onStartOver: () => void;
    onGames: () => void;
}

export function FinishCreating(props: FinishCreatingProps) {
    const { request, catalog, busy } = props;
    const review = useMemo(
        () => reviewRequest(request, "resume", catalog),
        [request, catalog],
    );
    return (
        <Page
            title="Finish creating your game"
            busy={busy}
            actions={
                <>
                    <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => props.onFinish(review)}
                    >
                        Finish creating
                    </button>
                    <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={props.onGames}
                    >
                        Back to games
                    </button>
                    <button
                        type="button"
                        className="secondary live-danger"
                        aria-describedby="live-start-over"
                        disabled={busy}
                        onClick={props.onStartOver}
                    >
                        Start over
                    </button>
                </>
            }
        >
            <p>
                This phone never got an answer when it created this game, so it
                may already exist. Finish creating it to get the team links, now
                or later from the games list. It won&apos;t make a second game.
            </p>
            <p className="live-section live-team live-confirm-detail">
                {review.detail}
            </p>
            <p
                id="live-start-over"
                className="live-message"
                data-tone="warning"
            >
                Start over deletes both team links from this phone. If this game
                already exists, nobody will be able to join it.
            </p>
        </Page>
    );
}
