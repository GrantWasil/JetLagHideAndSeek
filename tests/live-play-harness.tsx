import {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";

import { photoId } from "@/live/api";
import { type Board, createBoard, starterSetup } from "@/live/board";
import { toBase64 } from "@/live/play/photo";
import type { Command, TeamId, TeamView } from "@/live/protocol";
import { createGame, decide, type GameState, projectView } from "@/live/round";
import { RoundScreen } from "@/live/RoundScreen";
import type { CommandBody, Review } from "@/live/screen";
import { CATALOG_PATH, parseCatalog } from "@/live/transit";

import { DaysHarness } from "./live-play-days-harness";

interface Sent {
    team: TeamId;
    body: CommandBody;
    photoBytes?: number;
}

interface Pending {
    review: Review;
    revision: number;
    run: () => void;
    cancel: (why: string) => void;
}

declare global {
    interface Window {
        livePlay?: {
            ready: boolean;
            sent: Sent[];
            reviews: Review[];
            photo: (id: string) => string | null;
            act: (
                team: TeamId,
                body: CommandBody,
                photo?: string,
            ) => string | null;
            advance: (ms: number) => void;
            setConnected: (connected: boolean) => void;
            failPhotos: number;
            view: (team: TeamId) => TeamView;
            delayBoards?: (ms: number) => void;
            failNextBoard?: boolean;
        };
    }
}

function decode(base64: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

class Game {
    state: GameState = createGame();
    offset = 0;
    photos = new Map<string, Uint8Array<ArrayBuffer>>();
    private listeners = new Set<() => void>();
    private views = new Map<TeamId, TeamView>();

    constructor(private board: Board) {}

    now() {
        return Date.now() + this.offset;
    }

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    emit() {
        for (const listener of this.listeners) listener();
    }

    view(team: TeamId): TeamView {
        const next = projectView(this.state, team, this.now());
        const old = this.views.get(team);
        if (
            old &&
            old.revision === next.revision &&
            old.phase === next.phase &&
            old.roundNumber === next.roundNumber
        ) {
            return old;
        }
        this.views.set(team, next);
        return next;
    }

    apply(team: TeamId, body: CommandBody, photo?: string): string | null {
        const bytes = photo === undefined ? undefined : decode(photo);
        const command = {
            ...body,
            id: crypto.randomUUID(),
            expectedRevision: this.view(team).revision,
        } as Command;
        const result = decide({
            rules: {
                size: this.board.setup.size,
                hidingMinutes: this.board.setup.hidingMinutes,
                radiusMiles: this.board.setup.radiusMiles,
                eligibleStopIds: new Set(
                    this.board.stops.map((stop) => stop.id),
                ),
            },
            state: this.state,
            team,
            command,
            now: this.now(),
        });
        if (!result.ok) return result.reason;
        this.state = result.state;
        if (bytes && command.type === "answer") {
            this.photos.set(
                photoId(this.state.roundNumber, command.questionSeq),
                bytes,
            );
        }
        this.emit();
        return null;
    }
}

function useNow(game: Game) {
    const [now, setNow] = useState(() => game.now());
    useEffect(() => {
        const stop = game.subscribe(() => setNow(game.now()));
        const timer = setInterval(() => game.emit(), 1000);
        return () => {
            stop();
            clearInterval(timer);
        };
    }, [game]);
    return now;
}

function Review({
    pending,
    onClose,
}: {
    pending: Pending;
    onClose: () => void;
}) {
    const confirm = useRef<HTMLButtonElement>(null);
    useEffect(() => confirm.current?.focus(), []);
    return (
        <div className="harness-backdrop">
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="review-title"
                aria-describedby="review-detail"
                className="harness-dialog"
            >
                <h2 id="review-title">{pending.review.title}</h2>
                <p id="review-detail">{pending.review.detail}</p>
                <div>
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            pending.cancel("cancel");
                            onClose();
                        }}
                    >
                        Cancel
                    </button>
                    <button
                        ref={confirm}
                        type="button"
                        className="primary"
                        onClick={() => {
                            pending.run();
                            onClose();
                        }}
                    >
                        {pending.review.confirm}
                    </button>
                </div>
            </div>
        </div>
    );
}

function Screen({
    game,
    team,
    board,
    onGames,
}: {
    game: Game;
    team: TeamId;
    board: Board;
    onGames?: () => void;
}) {
    const now = useNow(game);
    const view = useSyncExternalStore(game.subscribe, () => game.view(team));
    const [connected, setConnected] = useState(true);
    const [pending, setPending] = useState<Pending | null>(null);
    const [stale, setStale] = useState<string | null>(null);
    const photoIds = useRef<string[]>([]);
    const ids = [...game.photos.keys()];
    if (ids.join() !== photoIds.current.join()) photoIds.current = ids;

    useEffect(() => {
        if (!window.livePlay) return;
        window.livePlay.setConnected = setConnected;
    }, []);

    useEffect(() => {
        if (pending && pending.revision !== view.revision) {
            pending.cancel("stale");
            setPending(null);
            setStale(
                "This changed while you were reviewing it. Check the latest round and try again.",
            );
        }
    }, [view, pending]);

    const onCommand = useCallback(
        (body: CommandBody, review: Review, photo?: string) =>
            new Promise<boolean>((resolve) => {
                window.livePlay?.reviews.push(review);
                setStale(null);
                setPending({
                    review,
                    revision: game.view(team).revision,
                    run: () => {
                        const problem = game.apply(team, body, photo);
                        window.livePlay?.sent.push({
                            team,
                            body,
                            photoBytes: photo
                                ? decode(photo).length
                                : undefined,
                        });
                        if (problem) setStale(`Not sent: ${problem}`);
                        resolve(problem === null);
                    },
                    cancel: () => resolve(false),
                });
            }),
        [game, team],
    );

    const loadPhoto = useCallback(
        async (id: string) => {
            await new Promise((resolve) => setTimeout(resolve, 150));
            const live = window.livePlay;
            if (live && live.failPhotos > 0) {
                live.failPhotos--;
                throw new Error("network");
            }
            const bytes = game.photos.get(id);
            if (!bytes) throw new Error("missing");
            return new Blob([bytes], { type: "image/jpeg" });
        },
        [game],
    );

    return (
        <>
            {stale ? (
                <p className="harness-banner" role="status">
                    {stale}
                </p>
            ) : null}
            <RoundScreen
                key={`${team}-${view.roundNumber}`}
                board={board}
                view={view}
                photoIds={photoIds.current}
                now={now}
                connected={connected}
                busy={pending !== null}
                onCommand={onCommand}
                onTeam={() =>
                    window.livePlay?.reviews.push({
                        title: "team",
                        detail: "",
                        confirm: "",
                    })
                }
                onGames={onGames}
                loadDayBoard={async () => board}
                loadPhoto={loadPhoto}
            />
            {pending ? (
                <Review pending={pending} onClose={() => setPending(null)} />
            ) : null}
        </>
    );
}

export default function App() {
    const [params] = useState(() => new URLSearchParams(location.search));
    return params.has("days") ? (
        <DaysHarness params={params} />
    ) : (
        <OneDateHarness params={params} />
    );
}

function OneDateHarness({ params }: { params: URLSearchParams }) {
    const [game, setGame] = useState<{ game: Game; board: Board } | null>(null);
    const team = (params.get("team") === "b" ? "b" : "a") as TeamId;
    const startStopId = params.get("start") ?? undefined;
    const size = params.get("size") === "medium" ? "medium" : "small";

    useEffect(() => {
        void fetch(CATALOG_PATH)
            .then((response) => response.json())
            .then((raw: unknown) => {
                const catalog = parseCatalog(raw);
                const result = createBoard(catalog, {
                    ...starterSetup(catalog, size, "2026-12-26"),
                    startStopId,
                });
                if (!result.ok) throw new Error("board");
                const created = new Game(result.board);
                window.livePlay = {
                    ready: true,
                    sent: [],
                    reviews: [],
                    photo: (id) => {
                        const bytes = created.photos.get(id);
                        return bytes ? toBase64(bytes) : null;
                    },
                    failPhotos: 0,
                    act: (who, body, photo) => created.apply(who, body, photo),
                    advance: (ms) => {
                        created.offset += ms;
                        created.emit();
                    },
                    setConnected: () => undefined,
                    view: (who) => created.view(who),
                };
                setGame({ game: created, board: result.board });
            });
    }, [size, startStopId]);

    if (!game) return <p>Loading board…</p>;
    return (
        <>
            <style>{`
                .harness-backdrop { position: fixed; inset: 0; z-index: 5000; display: grid; place-items: center; background: rgb(0 0 0 / 0.4); padding: 16px; }
                .harness-dialog { display: grid; gap: 12px; max-width: 420px; padding: 20px; border-radius: 12px; background: #fff; }
                .harness-dialog div { display: flex; gap: 8px; justify-content: flex-end; }
                .harness-banner { position: fixed; top: 64px; left: 8px; right: 8px; z-index: 4000; padding: 8px 12px; background: #fff4d6; border-radius: 8px; }
            `}</style>
            <Screen
                game={game.game}
                team={team}
                board={game.board}
                onGames={
                    params.has("games")
                        ? () =>
                              window.livePlay?.reviews.push({
                                  title: "games",
                                  detail: "",
                                  confirm: "",
                              })
                        : undefined
                }
            />
        </>
    );
}
