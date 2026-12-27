import { MapPin } from "lucide-react";
import type { ReactNode } from "react";

import type { BoardRoute, BoardStop } from "@/live/board";
import { requiredReplacement, rewardText } from "@/live/inquiry";
import type { CommandType, ExchangeRecord, TeamView } from "@/live/protocol";
import { stoppages } from "@/live/scoring";

import { clockTime, roundClock } from "./clock";
import { answerNote, answerText, type Atlas, describe } from "./questions";
import { formatRadius } from "./stops";
import { Action, StopLine } from "./ui";

export interface PlayActions {
    blocked: string | null;
    running: CommandType | null;
    start: () => void;
    lock: () => void;
    answer: () => void;
    finish: () => void;
    swap: () => void;
    plan: () => void;
    show: (seq: number) => void;
}

function ExchangeCard({
    exchange,
    atlas,
    title,
    photo,
    onShow,
}: {
    exchange: ExchangeRecord;
    atlas: Atlas;
    title: string;
    photo?: ReactNode;
    onShow: () => void;
}) {
    const text = describe(exchange.question, atlas);
    const reply = exchange.reply;
    const note = reply ? answerNote(reply.answer) : undefined;
    return (
        <div className="play-card">
            <p className="play-label">{title}</p>
            <p className="play-question__text">{text.text}</p>
            {!reply && text.hint && (
                <p className="play-muted small">{text.hint}</p>
            )}
            {reply ? (
                <p className="play-exchange__answer">
                    <strong>
                        {answerText(exchange.question, reply.answer)}
                    </strong>
                    {note ? <span> “{note}”</span> : null}
                </p>
            ) : (
                <p className="play-muted small">
                    Asked {clockTime(exchange.askedAt)}
                    {exchange.askedBy ? ` by ${exchange.askedBy}` : ""}
                </p>
            )}
            {photo}
            {exchange.question.kind === "manual" ? null : (
                <button type="button" className="play-link" onClick={onShow}>
                    <MapPin aria-hidden size={14} />
                    Show on map
                </button>
            )}
        </div>
    );
}

function FoundButton({ actions }: { actions: PlayActions }) {
    return (
        <div className="play-found">
            <p className="play-muted small">
                Once seekers spot the hiders and get within 5 feet, either team
                can tap Found to end the round.
            </p>
            <Action
                tone="secondary"
                label="Found"
                runningLabel="Ending round…"
                running={actions.running === "finish"}
                blocked={actions.blocked}
                onRun={actions.finish}
            />
        </div>
    );
}

export function PlayTab({
    view,
    atlas,
    routes,
    radiusMiles,
    hidingMinutes,
    hiders,
    seekers,
    late,
    lockStop,
    candidate,
    pending,
    answered,
    answeredPhoto,
    answerProblem,
    lockProblem,
    actions,
    lobbyDay,
    hidePicker,
    answerForm,
    status,
    score,
    movingNote,
    zoneTools,
}: {
    view: TeamView;
    atlas: Atlas;
    routes: ReadonlyMap<string, BoardRoute>;
    radiusMiles: number;
    hidingMinutes: number;
    hiders: string;
    seekers: string;
    late: boolean;
    lockStop: BoardStop | undefined;
    candidate: BoardStop | undefined;
    pending: ExchangeRecord | undefined;
    answered: ExchangeRecord | undefined;
    answeredPhoto: ReactNode;
    answerProblem: string | null;
    lockProblem: string | null;
    actions: PlayActions;
    lobbyDay: ReactNode;
    hidePicker: ReactNode;
    answerForm: ReactNode;
    status: ReactNode;
    score: ReactNode;
    /** Set while the hiders move to a new stop. */
    movingNote: ReactNode;
    zoneTools: ReactNode;
}) {
    const hider = view.role === "hider";
    const lock = view.role === "hider" ? view.lock : undefined;
    let body: ReactNode;
    let foot: ReactNode = null;

    const reward =
        answered && rewardText(answered, view.exchanges, stoppages(view));
    const lockAction = (
        <Action
            label="I'm here"
            runningLabel="Locking…"
            running={actions.running === "lock"}
            blocked={
                actions.blocked ??
                lockProblem ??
                (candidate
                    ? null
                    : "Choose a stop on the map or in the list first.")
            }
            onRun={actions.lock}
        />
    );

    const lockCard = lockStop ? (
        <div className="play-card">
            <p className="play-label">Your hiding stop</p>
            <StopLine stop={lockStop} routes={routes} />
            <p className="play-muted small">
                Locked {lock ? clockTime(lock.lockedAt) : ""}
                {lock?.lockedBy ? ` by ${lock.lockedBy}` : ""}. Your zone is the{" "}
                {formatRadius(radiusMiles)} circle. {seekers} can’t see it.
            </p>
        </div>
    ) : null;

    switch (view.phase) {
        case "lobby":
            body = (
                <section className="play-section" aria-labelledby="play-title">
                    <h2 id="play-title">
                        {hider
                            ? "Your team hides this round"
                            : `${hiders} hides this round`}
                    </h2>
                    {lobbyDay}
                    <p>
                        {hider
                            ? `When your team is ready, start the ${hidingMinutes}-minute countdown. Choose a listed hiding stop and tap I'm here when you arrive.`
                            : `You'll ask questions once their ${hidingMinutes}-minute countdown ends and they've locked a stop. You can plan questions now.`}
                    </p>
                    {hider ? null : (
                        <button
                            type="button"
                            className="secondary tinted"
                            onClick={actions.plan}
                        >
                            Plan questions
                        </button>
                    )}
                </section>
            );
            if (hider) {
                foot = (
                    <Action
                        label="Start hiding"
                        runningLabel="Starting…"
                        running={actions.running === "start"}
                        blocked={actions.blocked}
                        onRun={actions.start}
                    />
                );
            }
            break;
        case "hiding":
            if (hider && !lock) {
                body = hidePicker;
                foot = lockAction;
            } else if (hider) {
                body = (
                    <section
                        className="play-section"
                        aria-labelledby="play-title"
                    >
                        <h2 id="play-title">You’re hiding</h2>
                        {lockCard}
                        <p className="play-muted">
                            {late
                                ? "Hiding time is up. Seeking starts in a moment, when this phone next hears from the game."
                                : `Seeking starts when the countdown ends. ${seekers} can plan questions until then.`}
                        </p>
                    </section>
                );
            } else {
                body = (
                    <section
                        className="play-section"
                        aria-labelledby="play-title"
                    >
                        <h2 id="play-title">{hiders} is hiding</h2>
                        <p>
                            {late
                                ? `Hiding time is up. Seeking starts as soon as ${hiders} locks a stop.`
                                : `Seeking starts when the countdown ends, once ${hiders} has locked a stop.`}
                        </p>
                        <button
                            type="button"
                            className="secondary tinted"
                            onClick={actions.plan}
                        >
                            Plan questions
                        </button>
                    </section>
                );
            }
            break;
        case "seeking":
            if (movingNote) {
                body = (
                    <>
                        {movingNote}
                        {hider ? (
                            lock ? (
                                lockCard
                            ) : (
                                hidePicker
                            )
                        ) : (
                            <button
                                type="button"
                                className="secondary tinted"
                                onClick={actions.plan}
                            >
                                Plan questions
                            </button>
                        )}
                    </>
                );
                if (hider && !lock) foot = lockAction;
            } else if (hider) {
                body = (
                    <>
                        {status}
                        {pending ? (
                            answerForm
                        ) : (
                            <section
                                className="play-section"
                                aria-labelledby="play-title"
                            >
                                <h2 id="play-title">
                                    {requiredReplacement(view.exchanges)
                                        ? "Waiting for the replacement"
                                        : "No question waiting"}
                                </h2>
                                <p className="play-muted">
                                    {seekers} has asked {view.exchanges.length}{" "}
                                    {view.exchanges.length === 1
                                        ? "question"
                                        : "questions"}{" "}
                                    so far. A new one shows up here.
                                </p>
                                {reward && (
                                    <p className="play-hint">{reward}</p>
                                )}
                            </section>
                        )}
                        <section className="play-section">
                            {lockCard}
                            {zoneTools}
                            <FoundButton actions={actions} />
                        </section>
                        {score}
                    </>
                );
                if (pending) {
                    foot = (
                        <Action
                            label="Send answer"
                            runningLabel="Sending…"
                            running={actions.running === "answer"}
                            blocked={actions.blocked ?? answerProblem}
                            onRun={actions.answer}
                        />
                    );
                }
            } else {
                body = (
                    <>
                        {status}
                        <section
                            className="play-section"
                            aria-labelledby="play-title"
                        >
                            <h2 id="play-title">
                                {pending
                                    ? `Waiting for ${hiders}`
                                    : "Ask a question"}
                            </h2>
                            {zoneTools}
                            {!pending && reward && (
                                <p className="play-hint">{reward}</p>
                            )}
                            {pending ? (
                                <ExchangeCard
                                    exchange={pending}
                                    atlas={atlas}
                                    title={`Question ${pending.seq} · waiting for an answer`}
                                    onShow={() => actions.show(pending.seq)}
                                />
                            ) : answered ? (
                                <ExchangeCard
                                    exchange={answered}
                                    photo={answeredPhoto}
                                    atlas={atlas}
                                    title={`${hiders} answered question ${answered.seq}`}
                                    onShow={() => actions.show(answered.seq)}
                                />
                            ) : (
                                <p className="play-muted">
                                    Try questions on the Plan tab, then send
                                    one.
                                </p>
                            )}
                            <button
                                type="button"
                                className="secondary tinted"
                                onClick={actions.plan}
                            >
                                {pending
                                    ? "Plan the next question"
                                    : "Plan a question"}
                            </button>
                            <FoundButton actions={actions} />
                        </section>
                        {score}
                    </>
                );
            }
            break;
        case "finished": {
            const clock = roundClock(view, view.serverNow, hidingMinutes);
            body = (
                <>
                    <section
                        className="play-section"
                        aria-labelledby="play-title"
                    >
                        <h2 id="play-title">
                            {clock.label === "Found after"
                                ? `${hiders} found after`
                                : `${hiders} · final time`}{" "}
                            <span className="num">{clock.value}</span>
                        </h2>
                        <p className="play-muted num">
                            Seeking started{" "}
                            {view.seekingStartedAt
                                ? clockTime(view.seekingStartedAt)
                                : ""}{" "}
                            · found{" "}
                            {view.finishedAt ? clockTime(view.finishedAt) : ""}{" "}
                            · {view.exchanges.length}{" "}
                            {view.exchanges.length === 1
                                ? "question"
                                : "questions"}
                        </p>
                        {lockCard}
                        <p>
                            Swap roles to play the next round. {seekers} hides
                            next. This round stays in History.
                        </p>
                    </section>
                    {score}
                </>
            );
            foot = (
                <Action
                    label="Swap roles"
                    runningLabel="Swapping…"
                    running={actions.running === "swap"}
                    blocked={actions.blocked}
                    onRun={actions.swap}
                />
            );
            break;
        }
    }

    return (
        <>
            <div className="play-scroll">{body}</div>
            {foot ? <footer className="play-foot">{foot}</footer> : null}
        </>
    );
}
