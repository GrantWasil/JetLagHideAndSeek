import "./play.css";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import {
    type KeyboardEvent,
    memo,
    type ReactNode,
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
import { GameMap, type LatLng, useMapFocus } from "@/live/GameMap";
import { drawText, replacements, requiredReplacement } from "@/live/inquiry";
import { type StopState, useInspection } from "@/live/inspection";
import { AnswerForm } from "@/live/play/AnswerForm";
import { BoardTab } from "@/live/play/BoardTab";
import { elapsed } from "@/live/play/clock";
import { dated, dayName, dayToStart, startReview } from "@/live/play/days";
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
import { roundEvidence, zoneMiles } from "@/live/play/evidence";
import type { MapAnswers } from "@/live/play/EvidenceList";
import { HidePicker } from "@/live/play/HidePicker";
import { HistoryTab, type Shown } from "@/live/play/HistoryTab";
import { useAnalysis, useLocate, usePhotoDraft } from "@/live/play/hooks";
import {
    type Notice,
    noticeBetween,
    noticeText,
    type RoundNotice,
    sameNotice,
} from "@/live/play/notices";
import { type PlanPreview, PlanTab } from "@/live/play/PlanTab";
import { type DayActions, PlayDays } from "@/live/play/PlayDays";
import { type PlayActions, PlayTab } from "@/live/play/PlayTab";
import {
    answerFor,
    answerNote,
    answerText,
    atlasOf,
    describe,
    focusOf,
    NO_SHAPES,
    previewAnswers,
    type Shapes,
    shapesOf,
} from "@/live/play/questions";
import {
    buildAnswer,
    currentPick,
    emptyReply,
    type ReplyDraft,
} from "@/live/play/reply";
import { ReplyPhoto } from "@/live/play/ReplyPhoto";
import {
    RoundStatus,
    type ScoreControls,
    ScorePanel,
    Standings,
} from "@/live/play/Score";
import { SeekersDay, StartDay } from "@/live/play/StartDay";
import {
    formatCount,
    formatRadius,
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
import { useDaySettings } from "@/live/play/useDaySettings";
import { useIgnored } from "@/live/play/useIgnored";
import { type Tab, useKept } from "@/live/play/useKept";
import { MovingNote, SmallZoneNote, ZoneTools } from "@/live/play/ZoneTools";
import {
    type CommandType,
    MAX_QUESTIONS_PER_ROUND,
    openMove,
    type Question,
    usesResponseCard,
} from "@/live/protocol";
import {
    isLate,
    isPaused,
    scoredRound,
    scoreOf,
    stoppages,
} from "@/live/scoring";
import type { CommandBody, Review, RoundScreenProps } from "@/live/screen";
import { StopCard } from "@/live/StopCard";
import type { TransitStop } from "@/live/transit";

const TABS: { id: Tab; label: string }[] = [
    { id: "play", label: "Play" },
    { id: "plan", label: "Plan" },
    { id: "history", label: "History" },
    { id: "game", label: "Game" },
];

type RoundStopState = Exclude<StopState, "excluded">;
const STATUS_TEXT: Record<RoundStopState, string> = {
    in: "Still possible",
    ruledOut: "Ruled out by the answers",
    out: "Not in this game",
};

const StableMap = memo(GameMap);

function useStable<A extends unknown[]>(fn: (...args: A) => void) {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback((...args: A) => ref.current(...args), []);
}

export function RoundScreen(props: RoundScreenProps) {
    const { view, connected, busy, onCommand } = props;
    const kept = useKept(view);
    const blocked = !connected
        ? "You're offline. Shared actions come back when you reconnect."
        : busy
          ? "Wait for the last action to finish."
          : null;
    const days = useDaySettings(dated(view), blocked, onCommand);
    return (
        <>
            <Round
                key={JSON.stringify([
                    props.storageKey,
                    view.team,
                    view.roundNumber,
                    view.plan?.current.key,
                ])}
                {...props}
                blocked={blocked}
                kept={kept}
                dayActions={days.actions}
            />
            {days.editor}
        </>
    );
}

function Round({
    board,
    view,
    photoIds,
    now,
    blocked: waiting,
    kept,
    dayActions,
    onCommand,
    onTeam,
    onGames,
    loadPhoto,
    storageKey,
}: RoundScreenProps & {
    blocked: string | null;
    kept: ReturnType<typeof useKept>;
    dayActions: DayActions;
}) {
    const { hidingMinutes, radiusMiles: fullMiles } = board.setup;
    const radiusMiles = zoneMiles(view, fullMiles);
    const {
        analysis: fullAnalysis,
        status: placesStatus,
        retry,
    } = useAnalysis(board);
    const analysis = useMemo(
        () => fullAnalysis.withZone(radiusMiles),
        [fullAnalysis, radiusMiles],
    );
    const atlas = useMemo(() => atlasOf(board, analysis), [board, analysis]);
    const routes = atlas.routeById;
    const hider = view.role === "hider";
    const lock = view.role === "hider" ? view.lock : undefined;
    const hiders = teamName(view.hidingTeam);
    const seekers = teamName(otherTeam(view.hidingTeam));
    const pending = pendingExchange(view);
    const move = openMove(view);
    const leftStationId =
        view.role === "hider" ? view.leftStationId : undefined;
    const { ignored, toggle } = useIgnored(storageKey, view.roundNumber);
    const { applicable, list, confirmed } = useMemo(
        () =>
            roundEvidence(
                view,
                fullMiles,
                analysis,
                hider ? undefined : ignored,
            ),
        [view, fullMiles, analysis, hider, ignored],
    );
    const recent = lastAnswered(view);
    const answered = recent && applicable.includes(recent) ? recent : undefined;
    const late =
        view.phase === "hiding" &&
        view.deadline !== undefined &&
        now >= view.deadline;

    const { tab, setTab, latest, setLatest, own, setOwn } = kept;
    const { previous, trialCount } = kept;
    const datedView = dated(view);
    const startDay =
        datedView && dayToStart(datedView.plan, kept.pickedDate, now);
    const [panelPreference, setPanelPreference] = useState<boolean>();
    const [plan, dispatchPlan] = useReducer(reducePlan, board, initialPlan);
    const expanded =
        panelPreference ??
        (tab === "plan" && plan.draft.rule?.kind === "manual");
    const [candidateId, setCandidateId] = useState<string>();
    const [focusRequest, focusOn] = useMapFocus();
    const [shown, setShown] = useState<Shown>();
    const [reply, setReply] = useState<ReplyDraft>(() =>
        emptyReply(pending?.seq ?? null),
    );
    const photo = usePhotoDraft();
    const [planLocating, locatePlan] = useLocate();
    const [hideLocating, locateHide] = useLocate();
    const [answerLocating, locateAnswer, forgetAnswerFix] = useLocate();
    const [running, setRunning] = useState<CommandType | null>(null);
    const notice = sameNotice(latest, own) ? null : latest;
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
        const fresh = noticeBetween(before, view);
        if (!fresh) return;
        const lostAnswer =
            fresh.kind === "answered" &&
            draft.seq === fresh.seq &&
            (draft.touched || hasPhoto);
        const moved =
            before.roundNumber === view.roundNumber &&
            before.moves?.length !== view.moves?.length;
        if (moved) {
            dispatchPlan({ type: "moved" });
            setCandidateId(undefined);
        }
        const lostTrials =
            trialCount.current > 0 &&
            (moved || before.plan?.current.key !== view.plan?.current.key);
        setLatest({
            ...fresh,
            cleared: lostAnswer ? "answer" : lostTrials ? "trials" : undefined,
        });
    }, [view, previous, setLatest, trialCount]);
    useEffect(() => {
        trialCount.current = plan.trials.length;
    }, [trialCount, plan.trials]);

    const mapAnswers = useMemo<MapAnswers | undefined>(
        () => (hider ? undefined : { list, ignored, toggle }),
        [hider, list, ignored, toggle],
    );
    const ignoredCount = list.length - confirmed.length;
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
    const trialEvidence = useMemo<Evidence[]>(
        () => [
            ...confirmed,
            ...plan.trials
                .filter((trial) => trial.on)
                .map((trial) => ({
                    question: trial.question,
                    answer: answerFor(trial.outcome),
                })),
        ],
        [confirmed, plan.trials],
    );
    const preview = useMemo<PlanPreview>(
        () => ({
            ...previewAnswers(question, analysis, trialEvidence),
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
        }),
        [analysis, confirmed, trialEvidence, question, plan.trials],
    );
    const trialIds = useMemo(
        () =>
            trialEvidence.length === confirmed.length
                ? confirmedIds
                : analysis.possibleIds(trialEvidence),
        [analysis, confirmed, confirmedIds, trialEvidence],
    );
    const planIds =
        outcome === null
            ? trialIds
            : (preview.choices.get(outcome) ?? trialIds);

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

    const picking =
        hider &&
        (view.phase === "hiding" || move !== undefined) &&
        !lock &&
        tab === "play";
    const zoneId = hider
        ? (lock?.stationId ?? (picking ? candidateId : undefined))
        : undefined;
    const stateOf = useCallback(
        (id: string): RoundStopState => {
            if (possibleIds.has(id)) return "in";
            return atlas.stopById.has(id) ? "ruledOut" : "out";
        },
        [possibleIds, atlas],
    );
    const inspection = useInspection({
        feedVersion: board.feedVersion,
        date: board.setup.date,
        stopById: atlas.stopById,
        routeById: routes,
        stateOf,
        scope: picking ? "pick" : tab,
    });
    const { stop: inspected, line } = inspection;
    const inspecting = useRef(false);
    inspecting.current = inspected !== undefined;
    const candidate = candidateId ? atlas.stopById.get(candidateId) : undefined;
    const lockStop = lock ? atlas.stopById.get(lock.stationId) : undefined;

    const placePin = (pin: Pin) =>
        dispatchPlan({ type: "edit", action: { type: "pin", pin } });

    const inspect = useStable((stop: TransitStop, zoomIn?: boolean) => {
        inspection.inspect(stop);
        setPanelPreference(undefined);
        focusOn({ ...stop, onlyIfOffscreen: !zoomIn });
    });
    const onStop = useStable((stop: BoardStop) => {
        if (tab === "plan") placePin(stopPin(stop));
        else if (picking) setCandidateId(stop.id);
        else inspect(stop);
    });
    const onPoint = useStable((point: LatLng) => {
        if (tab !== "plan") return inspection.close();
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
        if (!inspecting.current) focusOn(found);
    });

    const opening =
        startDay &&
        view.phase === "lobby" &&
        own?.kind === "started" &&
        running === null;
    const blocked = opening
        ? `The countdown is on. Loading the ${dayName(startDay.date)} map…`
        : waiting;

    async function run(
        body: CommandBody,
        review: Review,
        options: { photo?: string; own?: Notice } = {},
    ): Promise<boolean> {
        setLatest(notice);
        setOwn(options.own ?? null);
        setRunning(body.type);
        try {
            const ok = await onCommand(body, review, options.photo);
            if (!ok) setOwn(null);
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
            : isPaused(view.pauses)
              ? "The round is paused. Resume it before you ask."
              : move
                ? `${hiders} is moving. Wait for the countdown and a new lock before asking again.`
                : pending
                  ? `Wait for ${hiders} to answer question ${pending.seq}.`
                  : view.exchanges.length >= MAX_QUESTIONS_PER_ROUND
                    ? "You've asked the most questions allowed this round."
                    : blocked;

    async function ask(sent: Question) {
        const { text, hint } = describe(sent, atlas);
        const ok = await run(
            { type: "ask", question: sent },
            {
                title: `Send this question to ${hiders}?`,
                detail: [
                    text,
                    hint,
                    sent.catalogId
                        ? drawText(sent.catalogId, view.exchanges) + "."
                        : "Custom question. Agree on the cost before sending.",
                    `${hiders} must answer before you can ask another.`,
                ]
                    .filter(Boolean)
                    .join(" "),
                confirm: "Send question",
            },
            { own: { kind: "asked", seq: view.exchanges.length + 1 } },
        );
        if (ok) {
            dispatchPlan({ type: "sent", question: sent });
            setTab("play");
        }
    }

    const answerMiles = zoneMiles(view, fullMiles, pending?.seq);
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
        return analysis
            .withZone(answerMiles)
            .suggest(pending.question, lock.stationId, position);
    }, [analysis, answerMiles, pending, lock, answerLocating]);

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
    const overdue = !!pending && isLate(pending, now, stoppages(view));
    const answerProblem =
        overdue && typeof built !== "string" && usesResponseCard(built)
            ? "The card window closed. Choose an answer."
            : isPaused(view.pauses)
              ? "The round is paused. Resume it before you answer."
              : photo.working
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
                own: { kind: "answered", seq: pending.seq },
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
                {
                    type: "start",
                    ...(datedView &&
                        startDay && {
                            dayKey: startDay.key,
                            expectedPlanVersion: datedView.plan.version,
                        }),
                },
                datedView && startDay
                    ? startReview({
                          day: startDay,
                          shown: datedView.plan.current,
                          now: nowRef.current,
                          hidingMinutes,
                          seekers,
                      })
                    : {
                          title: "Start hiding?",
                          detail: `The ${hidingMinutes}-minute countdown starts for both teams. ${seekers} can ask questions once it ends and you've locked a stop.`,
                          confirm: "Start hiding",
                      },
                { own: { kind: "started" } },
            ),
        lock: () => {
            if (!candidate) return;
            void run(
                { type: "lock", stationId: candidate.id },
                {
                    title: `Hide at ${candidate.name}?`,
                    detail: move
                        ? `Your new zone is the ${formatRadius(radiusMiles)} circle around ${candidate.name} (${stopMeta(candidate, routes)}). ${seekers} won't see which stop it is. ${now < move.deadline ? "Your lock stays private until the countdown ends. Seeking and scoring then resume automatically." : "Seeking and scoring resume as soon as you lock."}`
                        : `Your zone becomes the ${formatRadius(radiusMiles)} circle around ${candidate.name} (${stopMeta(candidate, routes)}). You can't change it unless you play Move, and ${seekers} won't see which stop it is. ${late ? "Seeking starts as soon as you lock." : "Seeking starts when the countdown ends."}`,
                    confirm: "I'm here",
                },
                { own: { kind: "locked" } },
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
                    detail: `This ends round ${view.roundNumber} for both teams. Seeking time so far: ${elapsed(current ? scoreOf(current, nowRef.current).active : 0)}.`,
                    confirm: "Found",
                },
                { own: { kind: "found" } },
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
            if (at) focusOn(at);
            setPanelPreference(undefined);
        },
    };

    const current = scoredRound(view);
    const scoreControls: ScoreControls = { blocked, running, onRun: run };
    const startMove = (minutes: number) =>
        void run(
            { type: "move", minutes },
            {
                title: "Play Move?",
                detail: `The score and questions pause for ${minutes} min or until you lock a different stop, whichever is later. Discard your hand. Earlier answers stop counting on both maps. The app won't show ${seekers} the stop you left (${lockStop?.name ?? "your old stop"}), so tell them yourself. You can't undo this. Don't play Move in the endgame.`,
                confirm: "Start moving",
            },
            { own: { kind: "moving" } },
        );
    const resizeZone = (miles: number) =>
        void run(
            { type: "resize-zone", radiusMiles: miles },
            {
                title: `Make your zone ${formatRadius(miles)}?`,
                detail:
                    miles < radiusMiles
                        ? `Your zone becomes the ${formatRadius(miles)} circle around ${lockStop?.name ?? "your stop"}. For Tiny Home, confirm you’re already within half the original radius of your stop and inside the new zone. ${seekers} will see the new size, but not your stop. Answers to earlier questions keep the size they had.`
                        : `This takes back the smaller zone. ${seekers} will see the new size, but not your stop.`,
                confirm: "Change zone",
            },
            { own: { kind: "zone" } },
        );

    const openNotice = (notice: RoundNotice) => {
        setLatest(null);
        inspection.close();
        if (notice.kind === "answered" && hider) {
            setTab("history");
            if (notice.seq)
                setShown({ round: view.roundNumber, seq: notice.seq });
        } else {
            setTab("play");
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

    let lobbyDay: ReactNode = null;
    if (datedView && startDay) {
        lobbyDay = hider ? (
            <StartDay
                plan={datedView.plan}
                day={startDay}
                pickedDate={kept.pickedDate}
                now={now}
                onPick={kept.pickDate}
            />
        ) : (
            <SeekersDay plan={datedView.plan} hiders={hiders} />
        );
    }

    const photoSet = useMemo(() => new Set(photoIds), [photoIds]);
    const count = possibleIds.size;
    const alert =
        hider &&
        pending !== undefined &&
        (tab !== "play" || inspected !== undefined);

    return (
        <div
            className="play"
            data-expanded={expanded ? "" : undefined}
            data-inspecting={inspected ? "" : undefined}
        >
            <TopBar
                view={view}
                now={now}
                hidingMinutes={hidingMinutes}
                onTeam={onTeam}
                onGames={onGames}
            />
            <div className="play-body">
                <div className="play-map">
                    <StableMap
                        boundary={board.setup.boundary}
                        stops={board.stops}
                        possibleIds={possibleIds}
                        selectedId={inspected?.id ?? zoneId}
                        radiusMiles={radiusMiles}
                        onStop={onStop}
                        onPoint={onPoint}
                        points={shapes.points}
                        start={board.startStop}
                        circles={shapes.circles}
                        lines={shapes.lines}
                        line={line}
                        onCloseLine={inspection.dismiss}
                        preview={tab === "plan" && mapQuestion !== undefined}
                        focusRequest={focusRequest}
                        hideOutside={
                            view.phase === "hiding" || view.phase === "seeking"
                        }
                    />
                </div>
                <aside className="play-panel" data-tab={tab} aria-label="Round">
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
                                        {ignoredCount > 0
                                            ? `, ${ignoredCount} ignored`
                                            : ""}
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
                            onClick={() => setPanelPreference(!expanded)}
                        >
                            {expanded ? (
                                <ChevronDown aria-hidden size={20} />
                            ) : (
                                <ChevronUp aria-hidden size={20} />
                            )}
                        </button>
                        <ul className="play-notices" aria-live="polite">
                            {notice && (
                                <li>
                                    <span>{noticeText(notice, view)}</span>
                                    {notice.kind === "asked" ||
                                    notice.kind === "answered" ||
                                    notice.kind === "found" ? (
                                        <button
                                            type="button"
                                            className="secondary compact"
                                            onClick={() => openNotice(notice)}
                                        >
                                            {notice.kind === "asked" && hider
                                                ? "Answer"
                                                : "Open"}
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        className="icon-button"
                                        aria-label="Dismiss"
                                        onClick={() => setLatest(null)}
                                    >
                                        <X aria-hidden size={16} />
                                    </button>
                                </li>
                            )}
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
                                    onClick={() => {
                                        setTab(item.id);
                                        inspection.close();
                                    }}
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
                    {inspected ? (
                        <StopCard
                            stop={inspected}
                            inspection={inspection}
                            routeById={routes}
                            status={
                                <p
                                    className={`stop-status is-${stateOf(inspected.id)}`}
                                >
                                    {STATUS_TEXT[stateOf(inspected.id)]}
                                </p>
                            }
                            onPick={inspect}
                        />
                    ) : null}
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
                                answeredPhoto={
                                    answered && (
                                        <ReplyPhoto
                                            round={view.roundNumber}
                                            seq={answered.seq}
                                            team={hiders}
                                            photoIds={photoSet}
                                            loadPhoto={loadPhoto}
                                        />
                                    )
                                }
                                answerProblem={answerProblem}
                                lockProblem={
                                    candidate && candidate.id === leftStationId
                                        ? "Move needs a new stop. Choose a different one."
                                        : null
                                }
                                actions={actions}
                                status={
                                    <RoundStatus
                                        {...scoreControls}
                                        pending={pending}
                                        view={view}
                                        now={now}
                                        hiders={hiders}
                                    />
                                }
                                score={
                                    current && (
                                        <ScorePanel
                                            {...scoreControls}
                                            round={current}
                                            roundNumber={view.roundNumber}
                                            now={now}
                                        />
                                    )
                                }
                                movingNote={
                                    move && (
                                        <MovingNote
                                            move={move}
                                            hiders={hiders}
                                            seekers={seekers}
                                            hider={hider}
                                            locked={!!lock}
                                            leftStop={
                                                leftStationId
                                                    ? atlas.stopById.get(
                                                          leftStationId,
                                                      )
                                                    : undefined
                                            }
                                        />
                                    )
                                }
                                zoneTools={
                                    hider ? (
                                        <ZoneTools
                                            key={radiusMiles}
                                            radiusMiles={radiusMiles}
                                            fullMiles={fullMiles}
                                            blocked={
                                                isPaused(view.pauses)
                                                    ? "Resume the round before changing your zone."
                                                    : blocked
                                            }
                                            moveBlocked={
                                                pendingSeq !== null
                                                    ? `Answer question ${pendingSeq} before you move.`
                                                    : requiredReplacement(
                                                            view.exchanges,
                                                        )
                                                      ? "Wait for the replacement question and answer it before you move."
                                                      : null
                                            }
                                            running={running}
                                            onMove={startMove}
                                            onResize={resizeZone}
                                        />
                                    ) : radiusMiles < fullMiles ? (
                                        <SmallZoneNote
                                            radiusMiles={radiusMiles}
                                            hiders={hiders}
                                        />
                                    ) : null
                                }
                                lobbyDay={lobbyDay}
                                hidePicker={
                                    <HidePicker
                                        stops={board.stops}
                                        routes={routes}
                                        radiusMiles={radiusMiles}
                                        selected={candidate}
                                        overdue={
                                            move && now >= move.deadline
                                                ? "move"
                                                : late
                                                  ? "hiding"
                                                  : undefined
                                        }
                                        locating={hideLocating}
                                        onLocate={() => {
                                            void locateHide().then((found) => {
                                                if (
                                                    found &&
                                                    !inspecting.current
                                                )
                                                    focusOn(found);
                                            });
                                        }}
                                        onPick={(stop) => {
                                            setCandidateId(stop.id);
                                            focusOn(stop);
                                        }}
                                    />
                                }
                                answerForm={
                                    pending ? (
                                        <AnswerForm
                                            overdue={overdue}
                                            canReplace={
                                                replacements(
                                                    view.exchanges,
                                                    board.setup.size,
                                                ).length > 0
                                            }
                                            cost={
                                                pending.question.catalogId
                                                    ? drawText(
                                                          pending.question
                                                              .catalogId,
                                                          view.exchanges,
                                                          pending.seq,
                                                      )
                                                    : undefined
                                            }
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
                                exchanges={view.exchanges}
                                plan={plan}
                                dispatch={dispatchPlan}
                                parsed={
                                    draft === plan.draft
                                        ? parsed
                                        : {
                                              ok: false,
                                              problem: "Updating preview…",
                                          }
                                }
                                preview={preview}
                                outcome={outcome}
                                analysis={analysis}
                                placesStatus={placesStatus}
                                board={board}
                                atlas={atlas}
                                env={env}
                                locating={planLocating}
                                seeker={!hider}
                                sendBlocked={askBlocked}
                                sending={running === "ask"}
                                answers={mapAnswers}
                                onSend={(sent) => void ask(sent)}
                                onLocate={(target) =>
                                    void locateForPlan(target)
                                }
                            />
                        ) : tab === "history" ? (
                            <HistoryTab
                                finished={view.phase === "finished"}
                                pauses={stoppages(view)}
                                roundNumber={view.roundNumber}
                                hidingTeam={view.hidingTeam}
                                exchanges={view.exchanges}
                                moves={view.moves}
                                answers={mapAnswers}
                                history={view.history}
                                atlas={atlas}
                                photoIds={photoSet}
                                loadPhoto={loadPhoto}
                                shown={shown}
                                onShow={setShown}
                                standings={<Standings view={view} />}
                                scoreFor={(round) => (
                                    <ScorePanel
                                        {...scoreControls}
                                        blocked={
                                            view.phase === "hiding"
                                                ? "Change past scores once seeking starts."
                                                : move
                                                  ? "Change past scores when Move ends."
                                                  : blocked
                                        }
                                        round={round}
                                        roundNumber={round.roundNumber}
                                        now={now}
                                    />
                                )}
                            />
                        ) : (
                            <BoardTab
                                board={board}
                                name={view.publicName}
                                days={
                                    datedView && (
                                        <PlayDays
                                            view={datedView}
                                            now={now}
                                            blocked={blocked}
                                            actions={dayActions}
                                        />
                                    )
                                }
                                routes={routes}
                                inspectedId={inspected?.id}
                                placesStatus={placesStatus}
                                onRetryPlaces={retry}
                                onInspect={(stop) =>
                                    inspect(stop, stop.routeIds.length > 1)
                                }
                                onShowStart={(start) => {
                                    focusOn(start);
                                    setPanelPreference(undefined);
                                }}
                            />
                        )}
                    </div>
                </aside>
            </div>
        </div>
    );
}
