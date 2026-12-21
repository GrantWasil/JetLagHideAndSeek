import "./session.css";

import { LoaderCircle } from "lucide-react";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";

import type { CreateRequest, Invite } from "@/live/api";
import { previewBoard, type Setup } from "@/live/board";
import { createClient, type Ending, type GameApi } from "@/live/client";
import { Confirmation } from "@/live/Confirmation";
import { onLiveRefresh } from "@/live/notifications";
import type { CommandBody, Review } from "@/live/screen";
import { browserEnvironment, GameSession } from "@/live/session";
import { Banners } from "@/live/session/Banners";
import { Confirmer } from "@/live/session/confirm";
import { Handoff } from "@/live/session/Handoff";
import {
    inviteFromHash,
    inviteLink,
    isJoinHash,
    newCreateRequest,
    randomId,
    type RandomSource,
    randomSource,
    sameInvite,
    teamInvites,
} from "@/live/session/invite";
import { JoinDialog } from "@/live/session/JoinDialog";
import {
    commandOperation,
    createOperation,
    createReview,
    prepareAction,
    rememberTeam,
} from "@/live/session/operations";
import { Page } from "@/live/session/Page";
import {
    browserStore,
    type Creation,
    type Prefs,
    type Store,
} from "@/live/session/store";
import { TeamPanel } from "@/live/session/TeamPanel";
import { useAlerts } from "@/live/session/useAlerts";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

import { RoundScreen } from "./RoundScreen";
import { SetupScreen } from "./SetupScreen";

type Problem = { title: string; detail: string };

type Route =
    | { screen: "setup" }
    | { screen: "handoff"; request: CreateRequest }
    | { screen: "recover"; request: CreateRequest }
    | { screen: "game"; invite: Invite }
    | ({ screen: "problem" } & Problem);

const BAD_LINK: Problem = {
    title: "This team link doesn't work",
    detail: "It may be cut off or mistyped. Paste the whole link, or ask your organizer to send it again.",
};

const INSECURE: Problem = {
    title: "Open the game over a secure connection",
    detail: "This browser can't make the random codes a game needs here. Open the game's https link instead.",
};

const ENDED: Record<Ending, Problem> = {
    401: BAD_LINK,
    403: {
        title: "This link isn't for this game",
        detail: "The game exists, but this link doesn't belong to it. Ask your organizer for your team's link.",
    },
    404: {
        title: "This game doesn't exist",
        detail: "It may have been removed. Ask your organizer for a new link, or set up a new game.",
    },
    410: {
        title: "This game has expired",
        detail: "Games are removed 21 days after they're created. Set up a new game to keep playing.",
    },
};

function linkRoute(): Route | null {
    const { hash, pathname, search } = window.location;
    if (!isJoinHash(hash)) return null;
    history.replaceState(history.state, "", pathname + search);
    const parsed = inviteFromHash(hash);
    return parsed.ok
        ? { screen: "game", invite: parsed.invite }
        : { screen: "problem", ...BAD_LINK };
}

function savedRoute(store: Store): Route {
    const creationRoute = (creation: Creation): Route => ({
        screen: creation.created ? "handoff" : "recover",
        request: creation.request,
    });
    const tabCreation = store.tabCreation();
    if (tabCreation) return creationRoute(tabCreation);
    const tab = store.tabInvite();
    if (tab) return { screen: "game", invite: tab };
    const saved = store.savedCreation();
    if (saved) return creationRoute(saved);
    const invite = store.savedInvite();
    return invite ? { screen: "game", invite } : { screen: "setup" };
}

let booted: Route | null = null;

function boot(store: Store, random: RandomSource | null): Route {
    if (!booted) {
        const link = linkRoute();
        booted = !random
            ? { screen: "problem", ...INSECURE }
            : (link ?? savedRoute(store));
    }
    return booted;
}

function useOnline(): boolean {
    return useSyncExternalStore(
        (notify) => {
            window.addEventListener("online", notify);
            window.addEventListener("offline", notify);
            return () => {
                window.removeEventListener("online", notify);
                window.removeEventListener("offline", notify);
            };
        },
        () => navigator.onLine !== false,
    );
}

type CatalogState =
    | { status: "loading" }
    | { status: "ready"; catalog: Catalog }
    | { status: "error" };

function useCatalog(active: boolean): [CatalogState, () => void] {
    const [state, setState] = useState<CatalogState>({ status: "loading" });
    const [attempt, setAttempt] = useState(0);
    const loaded = state.status === "ready";
    useEffect(() => {
        if (!active || loaded) return;
        const controller = new AbortController();
        setState({ status: "loading" });
        fetch(CATALOG_PATH, { signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw new Error("Catalog unavailable");
                return parseCatalog(await response.json());
            })
            .then(
                (catalog) => setState({ status: "ready", catalog }),
                () => {
                    if (!controller.signal.aborted)
                        setState({ status: "error" });
                },
            );
        return () => controller.abort();
    }, [active, loaded, attempt]);
    return [state, () => setAttempt((n) => n + 1)];
}

export default function App() {
    const store = useMemo(browserStore, []);
    const api = useMemo(() => createClient(), []);
    const random = useMemo(randomSource, []);
    const confirmer = useMemo(() => new Confirmer(), []);
    const [route, setRoute] = useState<Route>(() => boot(store, random));
    const [joinOpen, setJoinOpen] = useState(false);
    const [createError, setCreateError] = useState<string>();
    const dialog = useSyncExternalStore(
        confirmer.subscribe,
        confirmer.getState,
    );
    const online = useOnline();
    const [catalog, retryCatalog] = useCatalog(route.screen === "setup");

    const go = useCallback(
        (next: Route) => {
            confirmer.abandon();
            setJoinOpen(false);
            setRoute(next);
        },
        [confirmer],
    );

    const openInvite = useCallback(
        (invite: Invite) => {
            confirmer.abandon();
            setJoinOpen(false);
            setRoute((current) =>
                current.screen === "game" && sameInvite(current.invite, invite)
                    ? current
                    : { screen: "game", invite },
            );
        },
        [confirmer],
    );

    useEffect(() => {
        const onHash = () => {
            const next = linkRoute();
            if (next?.screen === "game") openInvite(next.invite);
            else if (next) go(next);
        };
        window.addEventListener("hashchange", onHash);
        return () => window.removeEventListener("hashchange", onHash);
    }, [go, openInvite]);

    const runCreate = useCallback(
        (request: CreateRequest, review: Review, now: boolean) => {
            setCreateError(undefined);
            const op = createOperation(api, store, request, review);
            void confirmer.ask(op, { now }).then((created) => {
                if (created) {
                    setRoute({ screen: "handoff", request });
                    return;
                }
                const pending = store.savedCreation();
                if (
                    pending?.request.gameId === request.gameId &&
                    !pending.created
                ) {
                    store.forgetCreation(request.gameId);
                }
                if (now) setRoute({ screen: "setup" });
            });
        },
        [api, store, confirmer],
    );

    const onCreate = useCallback(
        (setup: Setup) => {
            if (!random) return;
            const stops =
                catalog.status === "ready"
                    ? previewBoard(catalog.catalog, setup).stops.length
                    : undefined;
            const request = newCreateRequest(setup, random);
            runCreate(request, createReview(setup, stops), false);
        },
        [random, catalog, runCreate],
    );

    const failedCreate =
        dialog?.stage === "failed" && route.screen === "setup"
            ? dialog.message
            : undefined;
    useEffect(() => {
        if (failedCreate) setCreateError(failedCreate);
    }, [failedCreate]);

    let screen;
    switch (route.screen) {
        case "setup":
            screen =
                catalog.status === "ready" ? (
                    <SetupScreen
                        catalog={catalog.catalog}
                        onCreate={onCreate}
                        onJoin={() => setJoinOpen(true)}
                        creating={dialog?.stage === "sending"}
                        error={createError}
                    />
                ) : catalog.status === "loading" ? (
                    <Page title="Denver Hide & Seek" busy>
                        <p className="live-loading">
                            <LoaderCircle
                                className="spin"
                                size={20}
                                aria-hidden
                            />
                            Loading the RTD schedule…
                        </p>
                    </Page>
                ) : (
                    <Page
                        title="The RTD schedule didn't load"
                        actions={
                            <>
                                <button
                                    type="button"
                                    className="primary"
                                    onClick={retryCatalog}
                                >
                                    Try again
                                </button>
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => setJoinOpen(true)}
                                >
                                    Join a game
                                </button>
                            </>
                        }
                    >
                        <p>
                            Setting up a new game needs the schedule. Check your
                            connection and try again.
                        </p>
                    </Page>
                );
            break;
        case "handoff":
            screen = (
                <Handoff
                    request={route.request}
                    saving={store.saving}
                    onOpen={(team) =>
                        openInvite(teamInvites(route.request)[team])
                    }
                />
            );
            break;
        case "recover":
            screen = (
                <Page
                    title="Finish creating your game"
                    busy={dialog !== null}
                    actions={
                        <>
                            <button
                                type="button"
                                className="primary"
                                disabled={dialog !== null}
                                onClick={() =>
                                    runCreate(
                                        route.request,
                                        createReview(route.request.setup),
                                        true,
                                    )
                                }
                            >
                                Finish creating
                            </button>
                            <button
                                type="button"
                                className="secondary"
                                disabled={dialog !== null}
                                onClick={() => {
                                    store.forgetCreation(route.request.gameId);
                                    go({ screen: "setup" });
                                }}
                            >
                                Start over
                            </button>
                        </>
                    }
                >
                    <p>
                        This phone was creating a game when the page closed, and
                        it may already exist. Finish creating it to get the team
                        links. It won&apos;t make a second game.
                    </p>
                </Page>
            );
            break;
        case "game":
            screen = (
                <GameScreen
                    key={`${route.invite.gameId}.${route.invite.token}`}
                    invite={route.invite}
                    api={api}
                    store={store}
                    random={random}
                    confirmer={confirmer}
                    busy={dialog !== null}
                    onJoin={() => setJoinOpen(true)}
                    onExit={(problem) => {
                        store.forgetInvite(route.invite);
                        go(
                            problem
                                ? { screen: "problem", ...problem }
                                : { screen: "setup" },
                        );
                    }}
                />
            );
            break;
        case "problem":
            screen = (
                <Page
                    title={route.title}
                    actions={
                        <>
                            <button
                                type="button"
                                className="primary"
                                onClick={() => setJoinOpen(true)}
                            >
                                Paste a team link
                            </button>
                            {random && (
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => go({ screen: "setup" })}
                                >
                                    Set up a new game
                                </button>
                            )}
                        </>
                    }
                >
                    <p>{route.detail}</p>
                </Page>
            );
            break;
    }

    return (
        <>
            {screen}
            <JoinDialog
                open={joinOpen}
                onClose={() => setJoinOpen(false)}
                onJoin={openInvite}
            />
            <Confirmation
                dialog={dialog}
                offline={!online}
                onConfirm={() => void confirmer.confirm()}
                onCancel={() => confirmer.cancel()}
            />
        </>
    );
}

interface GameScreenProps {
    invite: Invite;
    api: GameApi;
    store: Store;
    random: RandomSource | null;
    confirmer: Confirmer;
    busy: boolean;
    onJoin: () => void;
    onExit: (problem?: Problem) => void;
}

const subscribeNone = () => () => {};

function GameScreen(props: GameScreenProps) {
    const { invite, api, store, random, confirmer } = props;
    const [session, setSession] = useState<GameSession | null>(null);
    const [teamOpen, setTeamOpen] = useState(false);
    const [prefs, setPrefs] = useState<Prefs | null>(null);
    const [, tick] = useState(0);
    const prefsRef = useRef(prefs);
    prefsRef.current = prefs;
    const exit = useRef(props.onExit);
    exit.current = props.onExit;

    useEffect(() => {
        const created = new GameSession(invite, browserEnvironment(api));
        setSession(created);
        created.start();
        const stopChecks = created.subscribe(() => confirmer.check());
        const onVisibility = () => {
            if (document.visibilityState === "visible") created.shown();
            else created.hidden();
        };
        const onShow = () => created.shown();
        const onOnline = () => created.refresh();
        const onOffline = () => created.wentOffline();
        document.addEventListener("visibilitychange", onVisibility);
        window.addEventListener("pageshow", onShow);
        window.addEventListener("online", onOnline);
        window.addEventListener("offline", onOffline);
        const stopRefresh = onLiveRefresh(() => created.refresh());
        return () => {
            stopChecks();
            stopRefresh();
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("pageshow", onShow);
            window.removeEventListener("online", onOnline);
            window.removeEventListener("offline", onOffline);
            created.stop();
        };
    }, [invite, api, confirmer]);

    const state = useSyncExternalStore(
        session?.subscribe ?? subscribeNone,
        () => session?.getState() ?? null,
    );
    const ready = state?.stage === "ready" ? state : null;
    const team = ready?.snapshot.view.team;

    useEffect(() => {
        if (state?.stage === "ended") exit.current(ENDED[state.status]);
    }, [state]);

    useEffect(() => {
        if (!team || !random) return;
        rememberTeam(store, api, invite, team);
        const existing = store.prefs(invite.gameId, team);
        const next = existing ?? { deviceId: randomId(random), alerts: false };
        if (!existing) store.savePrefs(invite.gameId, team, next);
        setPrefs(next);
        return store.watchPrefs(invite.gameId, team, (saved) =>
            setPrefs(saved ?? { deviceId: next.deviceId, alerts: false }),
        );
    }, [team, invite, store, api, random]);

    const isReady = ready !== null;
    useEffect(() => {
        if (!isReady || !session) return;
        let timer: ReturnType<typeof setTimeout>;
        const step = () => {
            const now = session.serverNow() ?? 0;
            tick(now);
            timer = setTimeout(step, 1000 - (now % 1000) + 5);
        };
        step();
        return () => clearTimeout(timer);
    }, [isReady, session]);

    const savePrefs = useCallback(
        (next: Prefs) => {
            if (!team) return;
            store.savePrefs(invite.gameId, team, next);
            setPrefs(next);
        },
        [store, invite.gameId, team],
    );

    const alerts = useAlerts(
        api,
        invite,
        ready?.snapshot.applicationServerKey ?? null,
        prefs,
        savePrefs,
    );

    const onCommand = useCallback(
        (body: CommandBody, review: Review, photo?: string) => {
            if (!session || !random) return Promise.resolve(false);
            return confirmer.ask(
                commandOperation(session, review, (view) =>
                    prepareAction(
                        view,
                        body,
                        randomId(random),
                        prefsRef.current?.name,
                        photo,
                    ),
                ),
            );
        },
        [session, random, confirmer],
    );

    const loadPhoto = useCallback(
        (id: string) =>
            session
                ? session.loadPhoto(id)
                : Promise.reject(new Error("The game isn't open.")),
        [session],
    );

    const onTeam = useCallback(() => setTeamOpen(true), []);

    if (!session || !state || state.stage !== "ready") {
        const problem = state?.stage === "joining" ? state.problem : undefined;
        return (
            <Page
                title={
                    problem
                        ? "Waiting for the game"
                        : "Opening your team's game"
                }
                busy={!problem}
                actions={
                    problem && (
                        <>
                            <button
                                type="button"
                                className="primary"
                                onClick={() => session?.refresh()}
                            >
                                Try again
                            </button>
                            <button
                                type="button"
                                className="secondary"
                                onClick={props.onJoin}
                            >
                                Paste a different link
                            </button>
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => props.onExit()}
                            >
                                Set up a new game
                            </button>
                        </>
                    )
                }
            >
                <p
                    className={problem ? undefined : "live-loading"}
                    role="status"
                >
                    {!problem && (
                        <LoaderCircle className="spin" size={20} aria-hidden />
                    )}
                    {problem ?? "Loading the board and round…"}
                </p>
            </Page>
        );
    }

    const { view, photoIds } = state.snapshot;

    function leave() {
        const current = prefsRef.current;
        if (current?.alerts && team) {
            void api.unsubscribe(invite, current.deviceId);
            store.savePrefs(invite.gameId, team, { ...current, alerts: false });
        }
        setTeamOpen(false);
        props.onExit();
    }

    return (
        <div className="live-shell">
            <Banners
                link={state.link}
                syncedAt={session.syncedAt()}
                saving={store.saving}
                onRetry={() => session.refresh()}
            />
            <div className="live-stage">
                <span className="sr-only" role="status">
                    Round {view.roundNumber}. Your team is{" "}
                    {view.role === "hider" ? "hiding" : "seeking"}.
                </span>
                <RoundScreen
                    key={`${view.team}:${view.roundNumber}`}
                    board={state.board}
                    view={view}
                    photoIds={photoIds}
                    now={session.serverNow() ?? view.serverNow}
                    connected={state.link === "online"}
                    busy={props.busy}
                    onCommand={onCommand}
                    onTeam={onTeam}
                    loadPhoto={loadPhoto}
                />
            </div>
            <TeamPanel
                open={teamOpen}
                onClose={() => setTeamOpen(false)}
                view={view}
                link={inviteLink(window.location.origin, invite)}
                name={prefs?.name}
                onName={(name) => {
                    if (prefs) savePrefs({ ...prefs, name });
                }}
                alerts={alerts.state}
                onAlerts={(on) => (on ? alerts.turnOn() : alerts.turnOff())}
                onJoinOther={() => {
                    setTeamOpen(false);
                    props.onJoin();
                }}
                onLeave={leave}
            />
        </div>
    );
}
