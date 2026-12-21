import "./play.css";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import {
    type KeyboardEvent,
    memo,
    useCallback,
    useDeferredValue,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";

import type { Evidence } from "@/live/analysis";
import type { BoardStop } from "@/live/board";
import { GameMap, type LatLng } from "@/live/GameMap";
import { AnswerForm } from "@/live/play/AnswerForm";
import { BoardTab } from "@/live/play/BoardTab";
import { elapsed } from "@/live/play/clock";
import {
    type DraftEnv,
    initialPlan,
    needsStop,
    type Pin,
    railNear,
    reducePlan,
    stopPin,
    type Target,
    toQuestion,
    validOutcome,
} from "@/live/play/draft";
import { HidePicker } from "@/live/play/HidePicker";
import { HistoryTab, type Shown } from "@/live/play/HistoryTab";
import { useAnalysis, useLocate, usePhotoDraft } from "@/live/play/hooks";
import { type Notice, noticesBetween } from "@/live/play/notices";
import { type PlanPreview, PlanTab } from "@/live/play/PlanTab";
import { type PlayActions, PlayTab } from "@/live/play/PlayTab";
import {
    answerFor,
    answerNote,
    answerText,
    atlasOf,
    confirmedEvidence,
    describe,
    focusOf,
    NO_SHAPES,
    outcomesOf,
    type Shapes,
    shapesOf,
} from "@/live/play/questions";
import {
    buildAnswer,
    currentPick,
    emptyReply,
    type ReplyDraft,
} from "@/live/play/reply";
import {
    formatCount,
    formatMiles,
    nearestStop,
    stopMeta,
} from "@/live/play/stops";
import {
    lastAnswered,
    otherTeam,
    pendingExchange,
    teamName,
} from "@/live/play/teams";
import { TopBar } from "@/live/play/TopBar";
import {
    type CommandType,
    MAX_QUESTIONS_PER_ROUND,
    type Question,
} from "@/live/protocol";
import type { CommandBody, Review, RoundScreenProps } from "@/live/screen";

type Tab = "play" | "plan" | "history" | "game";

const TABS: { id: Tab; label: string }[] = [
    { id: "play", label: "Play" },
    { id: "plan", label: "Plan" },
    { id: "history", label: "History" },
    { id: "game", label: "Game" },
];

const StableMap = memo(GameMap);

interface RoundNotice extends Notice {
    discarded: boolean;
}

function mergeNotices(
    list: readonly RoundNotice[],
    fresh: readonly RoundNotice[],
): RoundNotice[] {
    return [
        ...[...fresh].reverse(),
        ...list.filter((old) => !fresh.some((item) => item.key === old.key)),
    ].slice(0, 3);
}

function useStable<A extends unknown[]>(fn: (...args: A) => void) {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback((...args: A) => ref.current(...args), []);
}

export function RoundScreen({
    board,
    view,
    photoIds,
    now,
    connected,
    busy,
    onCommand,
    onTeam,
    loadPhoto,
}: RoundScreenProps) {
    const { analysis, areas, status: placesStatus, retry } = useAnalysis(board);
    const atlas = useMemo(() => atlasOf(board, areas), [board, areas]);
    const routes = atlas.routeById;
    const { radiusMiles, hidingMinutes } = board.setup;
    const hider = view.role === "hider";
    const lock = view.role === "hider" ? view.lock : undefined;
    const hiders = teamName(view.hidingTeam);
    const seekers = teamName(otherTeam(view.hidingTeam));
    const pending = pendingExchange(view);
    const answered = lastAnswered(view);
    const late =
        view.phase === "hiding" &&
        view.deadline !== undefined &&
        now >= view.deadline;

    const [tab, setTab] = useState<Tab>("play");
    const [expanded, setExpanded] = useState(false);
    const [plan, dispatchPlan] = useReducer(reducePlan, board, initialPlan);
    const [inspectId, setInspectId] = useState<string>();
    const [candidateId, setCandidateId] = useState<string>();
    const [focus, setFocus] = useState<LatLng>();
    const [shown, setShown] = useState<Shown>();
    const [reply, setReply] = useState<ReplyDraft>(() =>
        emptyReply(pending?.seq ?? null),
    );
    const photo = usePhotoDraft();
    const [planLocating, locatePlan] = useLocate();
    const [hideLocating, locateHide] = useLocate();
    const [answerLocating, locateAnswer, forgetAnswerFix] = useLocate();
    const [running, setRunning] = useState<CommandType | null>(null);
    const [notices, setNotices] = useState<RoundNotice[]>([]);
    const own = useRef(new Set<string>());
    const held = useRef(new Map<string, RoundNotice>());
    const previous = useRef(view);
    const draftState = useRef({ reply, hasPhoto: photo.photo !== null });
    draftState.current = { reply, hasPhoto: photo.photo !== null };
    const nowRef = useRef(now);
    nowRef.current = now;

    const pendingSeq = pending?.seq ?? null;
    const clearPhoto = photo.clear;
    useEffect(() => {
        if (draftState.current.reply.seq === pendingSeq) return;
        setReply(emptyReply(pendingSeq));
        clearPhoto();
        forgetAnswerFix();
    }, [pendingSeq, clearPhoto, forgetAnswerFix]);

    useEffect(() => {
        const before = previous.current;
        previous.current = view;
        if (before === view) return;
        const { reply: draft, hasPhoto } = draftState.current;
        const fresh = noticesBetween(before, view)
            .map((notice) => ({
                ...notice,
                discarded:
                    notice.kind === "answered" &&
                    draft.seq === notice.seq &&
                    (draft.touched || hasPhoto),
            }))
            .filter((notice) => {
                if (!own.current.has(notice.key)) return true;
                held.current.set(notice.key, notice);
                return false;
            });
        if (fresh.length === 0) return;
        setNotices((list) => mergeNotices(list, fresh));
    }, [view]);

    const confirmed = useMemo(
        () => confirmedEvidence(view.exchanges),
        [view.exchanges],
    );
    const confirmedIds = useMemo(
        () => analysis.possibleIds(confirmed),
        [analysis, confirmed],
    );

    const draft = useDeferredValue(plan.draft);
    const env = useMemo<DraftEnv>(
        () => ({
            atlas,
            nearby: (category, center, miles) =>
                analysis.places(category, center, miles),
            railNear: railNear(board.stops),
        }),
        [atlas, analysis, board],
    );
    const parsed = useMemo(() => toQuestion(draft, env), [draft, env]);
    const question = parsed.ok ? parsed.question : null;
    const outcome = validOutcome(question, plan.outcome);
    const activeTrials = useMemo<Evidence[]>(
        () =>
            plan.trials
                .filter((trial) => trial.on)
                .map((trial) => ({
                    question: trial.question,
                    answer: answerFor(trial.outcome),
                })),
        [plan.trials],
    );
    const preview = useMemo<PlanPreview>(() => {
        const available = question !== null && analysis.available(question);
        const base = [...confirmed, ...activeTrials];
        return {
            available,
            counts:
                question && available
                    ? outcomesOf(question).map((option) => ({
                          outcome: option,
                          count: analysis.possibleIds([
                              ...base,
                              { question, answer: answerFor(option) },
                          ]).size,
                      }))
                    : [],
            trialCounts: new Map(
                plan.trials.map((trial) => [
                    trial.id,
                    analysis.possibleIds([
                        ...confirmed,
                        {
                            question: trial.question,
                            answer: answerFor(trial.outcome),
                        },
                    ]).size,
                ]),
            ),
        };
    }, [analysis, confirmed, activeTrials, question, plan.trials]);
    const planIds = useMemo(() => {
        const evidence = [
            ...confirmed,
            ...activeTrials,
            ...(question && outcome !== null
                ? [{ question, answer: answerFor(outcome) }]
                : []),
        ];
        return evidence.length === confirmed.length
            ? confirmedIds
            : analysis.possibleIds(evidence);
    }, [analysis, confirmed, confirmedIds, activeTrials, question, outcome]);

    const planning = tab === "plan" && !plan.confirmedOnly;
    const possibleIds = planning ? planIds : confirmedIds;
    const trialShown = planning && possibleIds !== confirmedIds;

    const shownExchange = useMemo(() => {
        if (!shown) return undefined;
        const list =
            shown.round === view.roundNumber
                ? view.exchanges
                : view.history.find(
                      (round) => round.roundNumber === shown.round,
                  )?.exchanges;
        return list?.find((exchange) => exchange.seq === shown.seq);
    }, [shown, view]);

    const playQuestion =
        pending?.question ?? (hider ? undefined : answered?.question);
    const mapQuestion: Question | undefined =
        tab === "plan"
            ? plan.confirmedOnly
                ? undefined
                : (question ?? undefined)
            : tab === "history"
              ? shownExchange?.question
              : tab === "play"
                ? playQuestion
                : undefined;
    const fix =
        answerLocating.state === "found"
            ? answerLocating.fix
            : hideLocating.state === "found"
              ? hideLocating.fix
              : undefined;
    const showYou = hider && tab === "play" && fix !== undefined;
    const shapes = useMemo<Shapes>(() => {
        let base = NO_SHAPES;
        if (mapQuestion) {
            base = shapesOf(mapQuestion, atlas);
        } else if (tab === "plan" && !plan.confirmedOnly) {
            const { kind, point, end, source, custom } = plan.draft;
            const pins = [
                {
                    lat: point.lat,
                    lng: point.lng,
                    label: kind === "thermometer" ? "Start" : "Pin",
                },
                ...(kind === "thermometer"
                    ? [{ lat: end.lat, lng: end.lng, label: "End" }]
                    : []),
                ...(kind === "tentacles" && source === "custom"
                    ? custom.map((place) => ({
                          lat: place.lat,
                          lng: place.lng,
                          label: place.name || "Unnamed",
                      }))
                    : []),
            ];
            base = { ...NO_SHAPES, points: kind === "manual" ? [] : pins };
        }
        return showYou && fix
            ? {
                  ...base,
                  points: [
                      ...base.points,
                      { lat: fix.lat, lng: fix.lng, label: "You" },
                  ],
              }
            : base;
    }, [mapQuestion, atlas, tab, plan.confirmedOnly, plan.draft, showYou, fix]);

    const picking = hider && view.phase === "hiding" && !lock && tab === "play";
    const zoneId = hider
        ? (lock?.stationId ?? (picking ? candidateId : undefined))
        : undefined;
    const selectedId = inspectId ?? zoneId;
    const inspected = inspectId ? atlas.stopById.get(inspectId) : undefined;
    const candidate = candidateId ? atlas.stopById.get(candidateId) : undefined;
    const lockStop = lock ? atlas.stopById.get(lock.stationId) : undefined;

    const placePin = (pin: Pin) =>
        dispatchPlan({ type: "edit", action: { type: "pin", pin } });

    const onStop = useStable((stop: BoardStop) => {
        if (tab === "plan") {
            placePin(stopPin(stop));
        } else if (picking) {
            setCandidateId(stop.id);
            setInspectId(undefined);
        } else {
            setInspectId(stop.id);
        }
    });
    const onPoint = useStable((point: LatLng) => {
        if (tab !== "plan") {
            setInspectId(undefined);
            return;
        }
        if (needsStop(plan.draft) && plan.draft.target === "point") {
            const stop = nearestStop(board.stops, point);
            if (stop) placePin(stopPin(stop));
            return;
        }
        placePin({ lat: point.lat, lng: point.lng, label: "Map pin" });
    });

    const locateForPlan = useStable(async (target: Target) => {
        const found = await locatePlan();
        if (!found) return;
        dispatchPlan({ type: "edit", action: { type: "target", target } });
        const stop =
            needsStop(plan.draft) && target === "point"
                ? nearestStop(board.stops, found)
                : undefined;
        placePin(
            stop
                ? stopPin(stop)
                : { lat: found.lat, lng: found.lng, label: "Your location" },
        );
        setFocus({ lat: found.lat, lng: found.lng });
    });

    const blocked = !connected
        ? "You're offline. Shared actions come back when you reconnect."
        : busy
          ? "Wait for the last action to finish."
          : null;

    async function run(
        body: CommandBody,
        review: Review,
        options: { photo?: string; own?: string } = {},
    ): Promise<boolean> {
        if (options.own) own.current.add(options.own);
        setRunning(body.type);
        try {
            const ok = await onCommand(body, review, options.photo);
            if (options.own) {
                const notice = held.current.get(options.own);
                held.current.delete(options.own);
                if (!ok) {
                    own.current.delete(options.own);
                    if (notice)
                        setNotices((list) => mergeNotices(list, [notice]));
                }
            }
            return ok;
        } finally {
            setRunning(null);
        }
    }

    const askBlocked = hider
        ? "Only the seeking team sends questions."
        : view.phase === "lobby" || view.phase === "hiding"
          ? "You can send questions once seeking starts."
          : view.phase === "finished"
            ? "This round is over."
            : pending
              ? `Wait for ${hiders} to answer question ${pending.seq}.`
              : view.exchanges.length >= MAX_QUESTIONS_PER_ROUND
                ? "You've asked the most questions allowed this round."
                : blocked;

    async function ask(sent: Question) {
        const ok = await run(
            { type: "ask", question: sent },
            {
                title: `Send this question to ${hiders}?`,
                detail: `${describe(sent, atlas).text} ${hiders} must answer before you can ask another.`,
                confirm: "Send question",
            },
            { own: `${view.roundNumber}-${view.exchanges.length + 1}-asked` },
        );
        if (ok) {
            dispatchPlan({ type: "sent", question: sent });
            setTab("play");
        }
    }

    const suggestion = useMemo(() => {
        if (!pending || !lock || pending.question.kind === "manual")
            return null;
        const position =
            answerLocating.state === "found"
                ? {
                      lat: answerLocating.fix.lat,
                      lng: answerLocating.fix.lng,
                      accuracyMiles:
                          answerLocating.fix.accuracyMeters / 1609.344,
                  }
                : undefined;
        return analysis.suggest(pending.question, lock.stationId, position);
    }, [analysis, pending, lock, answerLocating]);

    const activeReply =
        reply.seq === pendingSeq ? reply : emptyReply(pendingSeq);
    const built = pending
        ? buildAnswer(
              pending.question,
              currentPick(activeReply, suggestion),
              activeReply.note,
              activeReply.text,
              photo.photo !== null,
          )
        : "No question is waiting.";
    const answerProblem = photo.working
        ? "Wait for the photo to finish."
        : typeof built === "string"
          ? built
          : null;

    async function sendAnswer() {
        if (!pending || typeof built === "string") return;
        const note = answerNote(built);
        const attached = photo.photo;
        const ok = await run(
            { type: "answer", questionSeq: pending.seq, answer: built },
            {
                title: `Send your answer to question ${pending.seq}?`,
                detail: `${seekers} will see “${answerText(pending.question, built)}”${note ? ` with your note “${note}”` : ""}.${attached ? ` Your photo goes with it. Check it shows only what you mean to share.` : ""}`,
                confirm: "Send answer",
            },
            {
                photo: attached?.base64,
                own: `${view.roundNumber}-${pending.seq}-answered`,
            },
        );
        if (ok) {
            setReply(emptyReply(null));
            photo.clear();
            forgetAnswerFix();
        }
    }

    const actions: PlayActions = {
        blocked,
        running,
        start: () =>
            void run(
                { type: "start" },
                {
                    title: "Start hiding?",
                    detail: `The ${hidingMinutes}-minute countdown starts for both teams. ${seekers} can ask questions once it ends and you've locked a stop.`,
                    confirm: "Start hiding",
                },
            ),
        lock: () => {
            if (!candidate) return;
            void run(
                { type: "lock", stationId: candidate.id },
                {
                    title: `Hide at ${candidate.name}?`,
                    detail: `Your zone becomes the ${formatMiles(radiusMiles)} circle around ${candidate.name} (${stopMeta(candidate, routes)}). You can't change it this round, and ${seekers} won't see which stop it is. ${late ? "Seeking starts as soon as you lock." : "Seeking starts when the countdown ends."}`,
                    confirm: "I'm here",
                },
            );
        },
        answer: () => void sendAnswer(),
        finish: () =>
            void run(
                { type: "finish" },
                {
                    title: hider
                        ? `Has ${seekers} found you?`
                        : `Found ${hiders}?`,
                    detail: `This ends round ${view.roundNumber} for both teams. Seeking time so far: ${elapsed(nowRef.current - (view.seekingStartedAt ?? nowRef.current))}.`,
                    confirm: "Found",
                },
                { own: `${view.roundNumber}-found` },
            ),
        swap: () =>
            void run(
                { type: "swap" },
                {
                    title: "Swap roles?",
                    detail: `Round ${view.roundNumber + 1} starts with ${seekers} hiding and ${hiders} seeking. Round ${view.roundNumber}'s time and questions stay in History.`,
                    confirm: "Swap roles",
                },
            ),
        plan: () => setTab("plan"),
        show: (seq) => {
            const exchange = view.exchanges.find((item) => item.seq === seq);
            const at = exchange ? focusOf(exchange.question) : undefined;
            if (at) setFocus({ lat: at.lat, lng: at.lng });
            setExpanded(false);
        },
    };

    const openNotice = (notice: RoundNotice) => {
        setNotices((list) => list.filter((item) => item.key !== notice.key));
        if (notice.kind === "answered" && hider) {
            setTab("history");
            if (notice.seq)
                setShown({ round: view.roundNumber, seq: notice.seq });
        } else {
            setTab("play");
        }
    };

    const noticeText = (notice: RoundNotice): string => {
        const exchange = view.exchanges.find((item) => item.seq === notice.seq);
        switch (notice.kind) {
            case "asked":
                return hider
                    ? `New question ${notice.seq} from ${seekers}.`
                    : `A teammate sent question ${notice.seq} to ${hiders}.`;
            case "answered":
                if (hider) {
                    return `A teammate answered question ${notice.seq}.${notice.discarded ? " Your unsent answer was cleared." : ""}`;
                }
                return exchange?.reply
                    ? `${hiders} answered question ${notice.seq}: ${answerText(exchange.question, exchange.reply.answer)}.`
                    : `${hiders} answered question ${notice.seq}.`;
            case "seeking":
                return "Seeking has started.";
            case "found":
                return `Round ${view.roundNumber} is over.`;
        }
    };

    const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const index = TABS.findIndex((item) => item.id === tab);
        const next = TABS[(index + step + TABS.length) % TABS.length].id;
        setTab(next);
        document.getElementById(`play-tab-${next}`)?.focus();
    };

    const photoSet = useMemo(() => new Set(photoIds), [photoIds]);
    const count = possibleIds.size;
    const alert = hider && pending !== undefined && tab !== "play";

    return (
        <div className="play" data-expanded={expanded ? "" : undefined}>
            <TopBar
                view={view}
                now={now}
                hidingMinutes={hidingMinutes}
                onTeam={onTeam}
            />
            <div className="play-body">
                <div className="play-map">
                    <StableMap
                        boundary={board.setup.boundary}
                        stops={board.stops}
                        possibleIds={possibleIds}
                        selectedId={selectedId}
                        radiusMiles={radiusMiles}
                        onStop={onStop}
                        onPoint={onPoint}
                        points={shapes.points}
                        circles={shapes.circles}
                        lines={shapes.lines}
                        preview={tab === "plan" && mapQuestion !== undefined}
                        focus={focus}
                    />
                    {inspected ? (
                        <section
                            className="play-stop-card"
                            aria-label={`Stop: ${inspected.name}`}
                        >
                            <div>
                                <h2>{inspected.name}</h2>
                                <p>{stopMeta(inspected, routes)}</p>
                                <p className="play-muted small">
                                    {possibleIds.has(inspected.id)
                                        ? trialShown
                                            ? "Still possible with your trials"
                                            : "Still possible"
                                        : trialShown
                                          ? "Ruled out by your trials"
                                          : "Ruled out by the answers"}
                                </p>
                            </div>
                            <button
                                type="button"
                                className="icon-button"
                                aria-label="Close stop details"
                                onClick={() => setInspectId(undefined)}
                            >
                                <X aria-hidden size={18} />
                            </button>
                        </section>
                    ) : null}
                </div>
                <aside className="play-panel" aria-label="Round">
                    <div className="play-head">
                        <div className="play-count" aria-live="polite">
                            <p data-zero={count === 0 ? "" : undefined}>
                                <strong className="num">
                                    {formatCount(count)}
                                </strong>{" "}
                                of{" "}
                                <span className="num">
                                    {formatCount(board.stops.length)}
                                </span>{" "}
                                zones possible
                                {trialShown ? (
                                    <span className="play-trial-tag">
                                        with trials
                                    </span>
                                ) : (
                                    <span className="play-muted small num">
                                        {" "}
                                        · {confirmed.length}{" "}
                                        {confirmed.length === 1
                                            ? "answer"
                                            : "answers"}
                                    </span>
                                )}
                            </p>
                            {count === 0 ? (
                                <p className="play-hint is-error">
                                    No zone fits. Check the answers or your
                                    trials.
                                </p>
                            ) : trialShown ? (
                                <p className="play-muted small num">
                                    {formatCount(confirmedIds.size)} from
                                    answers alone
                                </p>
                            ) : null}
                        </div>
                        <button
                            type="button"
                            className="icon-button play-toggle"
                            aria-expanded={expanded}
                            aria-label={
                                expanded
                                    ? "Show more map"
                                    : "Show more of the panel"
                            }
                            onClick={() => setExpanded(!expanded)}
                        >
                            {expanded ? (
                                <ChevronDown aria-hidden size={20} />
                            ) : (
                                <ChevronUp aria-hidden size={20} />
                            )}
                        </button>
                        <ul className="play-notices" aria-live="polite">
                            {notices.map((notice, index) => (
                                <li key={notice.key}>
                                    <span>{noticeText(notice)}</span>
                                    {index === 0 && notices.length > 1 ? (
                                        <span className="play-notices__more num">
                                            +{notices.length - 1}
                                            <span className="sr-only">
                                                {" "}
                                                more
                                            </span>
                                        </span>
                                    ) : null}
                                    {notice.kind === "seeking" ? null : (
                                        <button
                                            type="button"
                                            className="secondary compact"
                                            onClick={() => openNotice(notice)}
                                        >
                                            {notice.kind === "asked" && hider
                                                ? "Answer"
                                                : "Open"}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="icon-button"
                                        aria-label="Dismiss"
                                        onClick={() =>
                                            setNotices((list) =>
                                                list.filter(
                                                    (item) =>
                                                        item.key !== notice.key,
                                                ),
                                            )
                                        }
                                    >
                                        <X aria-hidden size={16} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                        <div
                            className="play-tabs"
                            role="tablist"
                            aria-label="Round sections"
                        >
                            {TABS.map((item) => (
                                <button
                                    key={item.id}
                                    id={`play-tab-${item.id}`}
                                    type="button"
                                    role="tab"
                                    className="play-tab"
                                    aria-selected={tab === item.id}
                                    aria-controls="play-tabpanel"
                                    tabIndex={tab === item.id ? 0 : -1}
                                    onClick={() => setTab(item.id)}
                                    onKeyDown={onTabKey}
                                >
                                    {item.label}
                                    {item.id === "play" && alert ? (
                                        <span className="play-tab__alert">
                                            <span className="sr-only">
                                                , question waiting
                                            </span>
                                        </span>
                                    ) : null}
                                    {item.id === "plan" &&
                                    plan.trials.length > 0 ? (
                                        <span className="play-tab__count num">
                                            {plan.trials.length}
                                        </span>
                                    ) : null}
                                </button>
                            ))}
                        </div>
                        {placesStatus === "failed" ? (
                            <p className="play-places-alert" role="status">
                                Place data didn’t load. Core questions still
                                work.
                                <button
                                    type="button"
                                    className="play-link"
                                    onClick={retry}
                                >
                                    Try again
                                </button>
                            </p>
                        ) : null}
                    </div>
                    <div
                        className="play-tabpanel"
                        id="play-tabpanel"
                        role="tabpanel"
                        aria-labelledby={`play-tab-${tab}`}
                    >
                        {tab === "play" ? (
                            <PlayTab
                                view={view}
                                atlas={atlas}
                                routes={routes}
                                radiusMiles={radiusMiles}
                                hidingMinutes={hidingMinutes}
                                hiders={hiders}
                                seekers={seekers}
                                late={late}
                                lockStop={lockStop}
                                candidate={candidate}
                                pending={pending}
                                answered={answered}
                                answerProblem={answerProblem}
                                actions={actions}
                                hidePicker={
                                    <HidePicker
                                        stops={board.stops}
                                        routes={routes}
                                        radiusMiles={radiusMiles}
                                        selected={candidate}
                                        late={late}
                                        locating={hideLocating}
                                        onLocate={() => {
                                            void locateHide().then((found) => {
                                                if (found)
                                                    setFocus({
                                                        lat: found.lat,
                                                        lng: found.lng,
                                                    });
                                            });
                                        }}
                                        onPick={(stop) => {
                                            setCandidateId(stop.id);
                                            setInspectId(undefined);
                                            setFocus({
                                                lat: stop.lat,
                                                lng: stop.lng,
                                            });
                                        }}
                                    />
                                }
                                answerForm={
                                    pending ? (
                                        <AnswerForm
                                            exchange={pending}
                                            atlas={atlas}
                                            reply={activeReply}
                                            onReply={(change) =>
                                                setReply((current) => ({
                                                    ...(current.seq ===
                                                    pending.seq
                                                        ? current
                                                        : emptyReply(
                                                              pending.seq,
                                                          )),
                                                    ...change,
                                                }))
                                            }
                                            suggestion={suggestion}
                                            locating={answerLocating}
                                            onLocate={() => void locateAnswer()}
                                            onForgetLocation={forgetAnswerFix}
                                            onShow={() =>
                                                actions.show(pending.seq)
                                            }
                                            photo={photo}
                                            seekers={seekers}
                                        />
                                    ) : null
                                }
                            />
                        ) : tab === "plan" ? (
                            <PlanTab
                                plan={plan}
                                dispatch={dispatchPlan}
                                parsed={parsed}
                                preview={preview}
                                outcome={outcome}
                                analysis={analysis}
                                placesStatus={placesStatus}
                                board={board}
                                atlas={atlas}
                                locating={planLocating}
                                seeker={!hider}
                                sendBlocked={askBlocked}
                                sending={running === "ask"}
                                onSend={(sent) => void ask(sent)}
                                onLocate={(target) =>
                                    void locateForPlan(target)
                                }
                            />
                        ) : tab === "history" ? (
                            <HistoryTab
                                roundNumber={view.roundNumber}
                                hidingTeam={view.hidingTeam}
                                exchanges={view.exchanges}
                                history={view.history}
                                atlas={atlas}
                                photoIds={photoSet}
                                loadPhoto={loadPhoto}
                                shown={shown}
                                onShow={(next) => {
                                    setShown(next);
                                    setInspectId(undefined);
                                }}
                            />
                        ) : (
                            <BoardTab
                                board={board}
                                routes={routes}
                                inspectedId={inspectId}
                                placesStatus={placesStatus}
                                onRetryPlaces={retry}
                                onInspect={(stop) => {
                                    setInspectId(stop.id);
                                    setFocus({ lat: stop.lat, lng: stop.lng });
                                    setExpanded(false);
                                }}
                            />
                        )}
                    </div>
                </aside>
            </div>
        </div>
    );
}
