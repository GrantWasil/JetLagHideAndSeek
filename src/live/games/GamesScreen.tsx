import "./games.css";

import { LoaderCircle, RefreshCw } from "lucide-react";
import {
    type ReactNode,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";

import type { Listing } from "@/live/directory";
import { teamName } from "@/live/play/teams";
import type { Store } from "@/live/session/store";

import type { DirectoryFeed } from "./directory-feed";
import {
    listGames,
    listingIds,
    phoneGames,
    type PhoneRow,
} from "./phone-games";

export interface GamesScreenProps {
    store: Store;
    feed: DirectoryFeed;
    /** True when the player came from another screen, so focus moves here. */
    returned: boolean;
    onCreate: () => void;
    onJoin: (expected?: Listing) => void;
    onOpen: (gameId: string) => void;
}

const STATUS: Record<Listing["status"], string> = {
    waiting: "Waiting",
    playing: "Playing",
    between: "Between rounds",
};

const ACTION: Record<PhoneRow["stage"], string> = {
    unconfirmed: "Finish",
    created: "Send links",
    joined: "Resume",
};

function phoneDetail({ stage, team, status }: PhoneRow): string {
    if (stage === "unconfirmed") return "Not finished creating";
    if (stage === "created") return "Team links not sent";
    const known = [team && teamName(team), status && STATUS[status]];
    return known.filter(Boolean).join(" · ") || "Joined on this phone";
}

function onReturn(listener: () => void): () => void {
    const onVisible = () => {
        if (document.visibilityState === "visible") listener();
    };
    const events = ["focus", "pageshow", "online"];
    document.addEventListener("visibilitychange", onVisible);
    for (const event of events) window.addEventListener(event, onVisible);
    return () => {
        document.removeEventListener("visibilitychange", onVisible);
        for (const event of events)
            window.removeEventListener(event, onVisible);
    };
}

function usePhoneGames(store: Store) {
    const [games, setGames] = useState(() => phoneGames(store));
    const [ids, setIds] = useState<ReadonlyMap<string, string> | null>(null);
    useEffect(() => {
        const update = () => setGames(phoneGames(store));
        const stopReturn = onReturn(update);
        window.addEventListener("storage", update);
        return () => {
            stopReturn();
            window.removeEventListener("storage", update);
        };
    }, [store]);
    useEffect(() => {
        let current = true;
        void listingIds(games).then((next) => {
            if (current) setIds(next);
        });
        return () => {
            current = false;
        };
    }, [games]);
    return { games, ids };
}

export function GamesScreen(props: GamesScreenProps) {
    const { store, feed, onJoin, onOpen } = props;
    const title = useRef<HTMLHeadingElement>(null);
    const { games, ids } = usePhoneGames(store);
    const directory = useSyncExternalStore(feed.subscribe, feed.getState);
    const listings = ids && directory.listings;
    const { phone, others } = useMemo(
        () => listGames(games, ids ?? new Map(), listings ?? []),
        [games, ids, listings],
    );

    useEffect(() => {
        feed.start();
        const stopReturn = onReturn(() => feed.refresh());
        return () => {
            stopReturn();
            feed.stop();
        };
    }, [feed]);

    const { returned } = props;
    useEffect(() => {
        if (returned) title.current?.focus();
    }, [returned]);

    let message: ReactNode = null;
    if (directory.failed) {
        message = (
            <>
                <p>
                    {listings
                        ? "The list didn't refresh, so it may be out of date."
                        : "The list didn't load. You can still create a game or join with a team link."}
                </p>
                <button
                    type="button"
                    className="secondary compact"
                    onClick={() => feed.reload()}
                >
                    Try again
                </button>
            </>
        );
    } else if (!listings) {
        message = (
            <p className="live-loading">
                <LoaderCircle className="spin" size={20} aria-hidden />
                Loading games…
            </p>
        );
    } else if (others.length === 0) {
        message = (
            <p>
                {phone.length > 0
                    ? "No other games are listed right now."
                    : "No games are listed right now."}
            </p>
        );
    }

    return (
        <div className="games">
            <header className="games-top">
                <div className="games-route" aria-hidden="true">
                    <img src="/live/icon.svg" alt="" width="48" height="48" />
                </div>
                <div className="games-top__row">
                    <h1 ref={title} tabIndex={-1}>
                        Denver Hide &amp; Seek
                    </h1>
                    <div className="games-actions">
                        <button
                            type="button"
                            className="primary"
                            onClick={props.onCreate}
                        >
                            Create game
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => onJoin()}
                        >
                            Join game
                        </button>
                    </div>
                </div>
            </header>
            <main className="games-body">
                {!store.saving && (
                    <p className="live-message" data-tone="warning">
                        This browser isn&apos;t saving games on this phone. Keep
                        your team links so you can come back.
                    </p>
                )}
                {phone.length > 0 && (
                    <section
                        className="games-section"
                        aria-labelledby="games-phone"
                    >
                        <h2 id="games-phone">On this phone</h2>
                        <ul className="games-line" data-mine>
                            {phone.map((game) => (
                                <GameRow
                                    key={game.gameId}
                                    name={game.name}
                                    detail={phoneDetail(game)}
                                    status={game.status}
                                    action={ACTION[game.stage]}
                                    onClick={() => onOpen(game.gameId)}
                                />
                            ))}
                        </ul>
                    </section>
                )}
                <section
                    className="games-section"
                    aria-labelledby="games-ongoing"
                >
                    <div className="games-head">
                        <h2 id="games-ongoing">Ongoing games</h2>
                        <button
                            type="button"
                            className="secondary compact"
                            aria-busy={directory.waiting}
                            onClick={() => feed.reload()}
                        >
                            <RefreshCw
                                className={
                                    directory.waiting ? "spin" : undefined
                                }
                                size={16}
                                aria-hidden
                            />
                            Refresh
                        </button>
                    </div>
                    <p className="live-muted">
                        Anyone can see these names. To join a game, you need one
                        of its team links.
                    </p>
                    <div className="games-message" role="status">
                        {message}
                    </div>
                    {others.length > 0 && (
                        <ul className="games-line">
                            {others.map((listing) => (
                                <GameRow
                                    key={listing.listingId}
                                    name={listing.name}
                                    detail={STATUS[listing.status]}
                                    status={listing.status}
                                    action="Join"
                                    onClick={() => onJoin(listing)}
                                />
                            ))}
                        </ul>
                    )}
                    {listings && directory.more && (
                        <button
                            type="button"
                            className="secondary"
                            aria-busy={directory.waiting}
                            onClick={() => feed.showMore()}
                        >
                            Show more games
                        </button>
                    )}
                </section>
            </main>
        </div>
    );
}

function GameRow(props: {
    name?: string;
    detail: string;
    status?: Listing["status"];
    action: string;
    onClick: () => void;
}) {
    return (
        <li data-status={props.status}>
            <button type="button" className="games-row" onClick={props.onClick}>
                <bdi className="games-row__name">
                    {props.name ?? "Unlisted game"}
                </bdi>{" "}
                <span className="games-row__detail">{props.detail}</span>{" "}
                <span className="games-row__action">{props.action}</span>
            </button>
        </li>
    );
}
