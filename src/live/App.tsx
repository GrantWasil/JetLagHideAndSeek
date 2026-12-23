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
import type { Setup } from "@/live/board";
import { createClient, type Ending, type GameApi } from "@/live/client";
import { Confirmation } from "@/live/Confirmation";
import type { Listing } from "@/live/directory";
import { DirectoryFeed, fetchDirectory } from "@/live/games/directory-feed";
import { FinishCreating } from "@/live/games/FinishCreating";
import { GamesScreen } from "@/live/games/GamesScreen";
import { noticedInvite } from "@/live/games/phone-games";
import { reviewRequest } from "@/live/games/review";
import { onLiveRefresh } from "@/live/notifications";
import type { PlanInput } from "@/live/plan";
import type { CommandBody, Review } from "@/live/screen";
import { browserEnvironment, GameSession } from "@/live/session";
import { Banners } from "@/live/session/Banners";
import { Confirmer } from "@/live/session/confirm";
import { Handoff } from "@/live/session/Handoff";
import {
    inviteFromHash,
    inviteLink,
    isJoinHash,
    isNoticeHash,
    newCreateRequest,
    noticeFromHash,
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
import { useBackToClose } from "@/live/session/useBackToClose";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

import { RoundScreen } from "./RoundScreen";
import { SetupScreen } from "./SetupScreen";

type Problem = { title: string; detail: string };

type Route =
    | { screen: "games"; returned: boolean }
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
        detail: "It may have been removed. Ask your organizer for a new link, or create a new game.",
    },
    410: {
        title: "This game has expired",
        detail: "Games are removed 21 days after they're created. Create a new game to keep playing.",
    },
};

function hashRoute(store: Store): Route | null {
    const { hash, pathname, search } = window.location;
    const join = isJoinHash(hash);
    if (!join && !isNoticeHash(hash)) return null;
    history.replaceState(history.state, "", pathname + search);
    if (join) {
        const parsed = inviteFromHash(hash);
        return parsed.ok
            ? { screen: "game", invite: parsed.invite }
            : { screen: "problem", ...BAD_LINK };
    }
    const deviceId = noticeFromHash(hash);
    const invite = deviceId && noticedInvite(store, deviceId);
    return invite
        ? { screen: "game", invite }
        : { screen: "games", returned: false };
}

function creationRoute({ request, created }: Creation): Route {
    return { screen: created ? "handoff" : "recover", request };
}

function tabRoute(store: Store): Route {
    // A creation can finish after this tab moved on to a game, so the game wins.
    const invite = store.tabInvite();
    if (invite) return { screen: "game", invite };
    const creation = store.tabCreation();
    return creation
        ? creationRoute(creation)
        : { screen: "games", returned: false };
}

let booted: Route | null = null;

function boot(store: Store, random: RandomSource | null): Route {
    if (!booted) {
        const link = hashRoute(store);
        booted = !random
            ? { screen: "problem", ...INSECURE }
            : (link ?? tabRoute(store));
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

function browserFeed(): DirectoryFeed {
    return new DirectoryFeed({
        page: fetchDirectory,
        setTimer(run, ms) {
            const timer = setTimeout(run, ms);
            return () => clearTimeout(timer);
        },
        visible: () => document.visibilityState === "visible",
    });
}

/**
 * Makes the phone's Back return to the games list. Opening a link in this tab
 * fires the same event, and only that changes the hash.
 */
function BackToGames({ onBack }: { onBack: () => void }) {
    const hash = useRef(window.location.hash);
    useBackToClose(true, () => {
        if (window.location.hash === hash.current) onBack();
    });
    return null;
}

/**
 * Keeps the entry of a dialog that hands over to another screen or dialog. Its
 * own step back would otherwise also undo the entry the next one adds.
 */
function keepHistoryEntry() {
    history.replaceState(null, "");
}

export default function App() {
    const store = useMemo(browserStore, []);
    const api = useMemo(() => createClient(), []);
    const random = useMemo(randomSource, []);
    const feed = useMemo(browserFeed, []);
    const confirmer = useMemo(() => new Confirmer(), []);
    const [route, setRoute] = useState<Route>(() => boot(store, random));
    const [joining, setJoining] = useState<{ expected?: Listing } | null>(null);
    const [links, setLinks] = useState(0);
    const visit = useRef(0);
    const [createError, setCreateError] = useState<string>();
    const dialog = useSyncExternalStore(
        confirmer.subscribe,
        confirmer.getState,
    );
    const online = useOnline();
    const [catalog, retryCatalog] = useCatalog(
        route.screen === "setup" || route.screen === "recover",
    );
    const schedule = catalog.status === "ready" ? catalog.catalog : undefined;

    const go = useCallback(
        (next: Route) => {
            visit.current++;
            confirmer.abandon();
            setJoining(null);
            setRoute(next);
        },
        [confirmer],
    );

    const openInvite = useCallback(
        (invite: Invite) => {
            visit.current++;
            confirmer.abandon();
            setJoining(null);
            setRoute((current) =>
                current.screen === "game" && sameInvite(current.invite, invite)
                    ? current
                    : { screen: "game", invite },
            );
        },
        [confirmer],
    );

    const openGames = useCallback(() => {
        store.clearTab();
        go({ screen: "games", returned: true });
    }, [store, go]);

    const openSetup = useCallback(() => {
        store.clearTab();
        setCreateError(undefined);
        go({ screen: "setup" });
    }, [store, go]);

    const openFromPhone = useCallback(
        (gameId: string) => {
            const saved = store
                .savedGames()
                .find(({ invite }) => invite.gameId === gameId);
            const creation = store
                .creations()
                .find(({ request }) => request.gameId === gameId);
            store.clearTab();
            if (saved) {
                store.saveInvite(saved.invite);
                openInvite(saved.invite);
            } else if (creation) {
                store.saveCreation(creation);
                go(creationRoute(creation));
            }
        },
        [store, go, openInvite],
    );

    const openJoin = useCallback(() => setJoining({}), []);

    useEffect(() => {
        const onHash = () => {
            setLinks((count) => count + 1);
            const next = hashRoute(store);
            if (next?.screen === "game") openInvite(next.invite);
            else if (next) go(next);
        };
        window.addEventListener("hashchange", onHash);
        return () => window.removeEventListener("hashchange", onHash);
    }, [store, go, openInvite]);

    const runCreate = useCallback(
        (request: CreateRequest, review: Review, resuming: boolean) => {
            setCreateError(undefined);
            const started = visit.current;
            const { hash } = window.location;
            const op = createOperation(api, store, request, review);
            void confirmer.ask(op, { now: resuming }).then((created) => {
                // Opening a link closes the dialog before hashchange fires.
                // That isn't a cancel, so the unfinished game stays listed.
                if (visit.current !== started || window.location.hash !== hash)
                    return;
                if (created) {
                    go({ screen: "handoff", request });
                    return;
                }
                const pending = store
                    .creations()
                    .find((other) => other.request.gameId === request.gameId);
                // Without an answer the game may exist, and nothing else holds
                // its team links.
                if (pending) go(creationRoute(pending));
                else if (resuming) openGames();
            });
        },
        [api, store, confirmer, go, openGames],
    );

    const onCreate = useCallback(
        (setup: Setup, options?: { publicName: string; plan: PlanInput }) => {
            if (!random) return;
            const request = newCreateRequest(setup, random, options);
            runCreate(request, reviewRequest(request, schedule), false);
        },
        [random, schedule, runCreate],
    );

    const failedCreate =
        dialog?.stage === "failed" && route.screen === "setup"
            ? dialog.message
            : undefined;
    useEffect(() => {
        if (failedCreate) setCreateError(failedCreate);
    }, [failedCreate]);

    const backToGames = (
        <button type="button" className="secondary" onClick={openGames}>
            Back to games
        </button>
    );

    let screen;
    switch (route.screen) {
        case "games":
            screen = (
                <GamesScreen
                    store={store}
                    feed={feed}
                    returned={route.returned}
                    onCreate={openSetup}
                    onJoin={(expected) => setJoining({ expected })}
                    onOpen={openFromPhone}
                />
            );
            break;
        case "setup":
            screen =
                catalog.status === "ready" ? (
                    <SetupScreen
                        catalog={catalog.catalog}
                        onCreate={onCreate}
                        onJoin={openJoin}
                        onGames={openGames}
                        creating={dialog?.stage === "sending"}
                        error={createError}
                    />
                ) : catalog.status === "loading" ? (
                    <Page title="Denver Hide & Seek" busy actions={backToGames}>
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
                                    onClick={openJoin}
                                >
                                    Join a game
                                </button>
                                {backToGames}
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
                    onGames={openGames}
                />
            );
            break;
        case "recover":
            screen = (
                <FinishCreating
                    request={route.request}
                    catalog={schedule}
                    busy={dialog !== null}
                    onFinish={(review) =>
                        runCreate(route.request, review, true)
                    }
                    onStartOver={() => {
                        store.forgetCreation(route.request.gameId);
                        openSetup();
                    }}
                    onGames={openGames}
                />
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
                    onJoin={openJoin}
                    onGames={openGames}
                    onLeave={() => {
                        store.forgetInvite(route.invite);
                        openGames();
                    }}
                    onEnded={(status) => {
                        store.forgetInvite(route.invite);
                        if (status === 404 || status === 410)
                            store.forgetCreation(route.invite.gameId);
                        go({ screen: "problem", ...ENDED[status] });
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
                                onClick={openJoin}
                            >
                                Paste a team link
                            </button>
                            {random && backToGames}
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
            {route.screen !== "games" && (
                <BackToGames key={links} onBack={openGames} />
            )}
            {screen}
            <JoinDialog
                open={joining !== null}
                expected={joining?.expected}
                onClose={() => setJoining(null)}
                onJoin={(invite) => {
                    keepHistoryEntry();
                    openInvite(invite);
                }}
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
    onGames: () => void;
    onLeave: () => void;
    onEnded: (status: Ending) => void;
}

const subscribeNone = () => () => {};

function GameScreen(props: GameScreenProps) {
    const { invite, api, store, random, confirmer, onGames } = props;
    const [session, setSession] = useState<GameSession | null>(null);
    const [teamOpen, setTeamOpen] = useState(false);
    const [prefs, setPrefs] = useState<Prefs | null>(null);
    const [, tick] = useState(0);
    const prefsRef = useRef(prefs);
    prefsRef.current = prefs;
    const ended = useRef(props.onEnded);
    ended.current = props.onEnded;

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
    const publicName = ready?.snapshot.view.publicName;

    useEffect(() => {
        if (state?.stage === "ended") ended.current(state.status);
    }, [state]);

    useEffect(() => {
        if (!team || !random) return;
        rememberTeam(store, api, invite, team, publicName);
        const existing = store.prefs(invite.gameId, team);
        const next = existing ?? { deviceId: randomId(random), alerts: false };
        if (!existing) store.savePrefs(invite.gameId, team, next);
        setPrefs(next);
        return store.watchPrefs(invite.gameId, team, (saved) =>
            setPrefs(saved ?? { deviceId: next.deviceId, alerts: false }),
        );
    }, [team, publicName, invite, store, api, random]);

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

    const savedPrefs = useCallback(
        () => (team ? store.prefs(invite.gameId, team) : null),
        [store, invite.gameId, team],
    );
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
        savedPrefs,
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
                    <>
                        {problem && (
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
                            </>
                        )}
                        <button
                            type="button"
                            className="secondary"
                            onClick={onGames}
                        >
                            Back to games
                        </button>
                    </>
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
        props.onLeave();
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
                    onGames={onGames}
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
                onGames={onGames}
                onJoinOther={() => {
                    keepHistoryEntry();
                    setTeamOpen(false);
                    props.onJoin();
                }}
                onLeave={leave}
            />
        </div>
    );
}
