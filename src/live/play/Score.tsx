import "./score.css";

import { useId, useState } from "react";

import {
    type Amount,
    type CommandType,
    type ExchangeRecord,
    MAX_ADJUSTMENT_MINUTES,
    MAX_ADJUSTMENT_PERCENT,
    type TeamView,
} from "@/live/protocol";
import {
    adjustmentMs,
    bestRuns,
    isLate,
    isPaused,
    replyTimeLeft,
    type ScoredRound,
    scoreOf,
    stoppages,
} from "@/live/scoring";
import type { CommandBody, Review } from "@/live/screen";

import { clockTime, elapsed, remaining } from "./clock";
import { teamName } from "./teams";
import { Action, Choices } from "./ui";

export interface ScoreControls {
    blocked: string | null;
    running: CommandType | null;
    onRun: (body: CommandBody, review: Review) => Promise<boolean>;
}

const signed = (ms: number) => `${ms < 0 ? "−" : "+"}${elapsed(Math.abs(ms))}`;

function amountText({ unit, value }: Amount): string {
    if (unit === "percent") return `+${value}%`;
    return `${value < 0 ? "−" : "+"}${Math.abs(value)} min`;
}

const who = ({ team, by }: { team: "a" | "b"; by?: string }) =>
    by ? `${teamName(team)}, ${by}` : teamName(team);

type Kind = "bonus" | "penalty" | "percent";

const KINDS: { id: Kind; label: string }[] = [
    { id: "bonus", label: "Bonus" },
    { id: "penalty", label: "Penalty" },
    { id: "percent", label: "% bonus" },
];

function readAmount(kind: Kind, text: string): Amount | string {
    const max =
        kind === "percent" ? MAX_ADJUSTMENT_PERCENT : MAX_ADJUSTMENT_MINUTES;
    const value = /^\d{1,4}$/.test(text.trim()) ? Number(text) : 0;
    if (value < 1 || value > max) {
        return `Enter a whole number from 1 to ${max}.`;
    }
    if (kind === "percent") return { unit: "percent", value };
    return { unit: "minutes", value: kind === "penalty" ? -value : value };
}

function AdjustmentForm({
    roundNumber,
    over,
    blocked,
    running,
    onRun,
}: ScoreControls & { roundNumber: number; over: boolean }) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [kind, setKind] = useState<Kind>("bonus");
    const [text, setText] = useState("");
    const [reason, setReason] = useState("");
    const amount = readAmount(kind, text);
    const problem =
        typeof amount === "string"
            ? amount
            : reason.trim()
              ? null
              : "Say what it’s for.";

    async function add() {
        if (typeof amount === "string") return;
        const ok = await onRun(
            { type: "adjust", roundNumber, amount, reason: reason.trim() },
            {
                title: `Add ${amountText(amount)} to round ${roundNumber}?`,
                detail: `Reason: ${reason.trim()}. Both teams see this. You can undo it later.`,
                confirm: "Add to score",
            },
        );
        if (ok) {
            setText("");
            setReason("");
        }
    }

    return (
        <>
            <button
                type="button"
                className="play-link"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                Add a bonus or penalty
            </button>
            {open ? (
                <div className="play-score__form">
                    {!over && (
                        <p className="play-hint">
                            Both teams see entries immediately. Wait until the
                            catch to enter bonuses from cards still in your
                            hand.
                        </p>
                    )}
                    <Choices
                        legend="Type"
                        name={`${id}-kind`}
                        options={KINDS}
                        value={kind}
                        onChange={setKind}
                    />
                    {kind === "percent" ? (
                        <p className="play-muted small">
                            Worked out on the time that counts, before other
                            bonuses. Percentages don’t compound.
                        </p>
                    ) : null}
                    <div className="play-field">
                        <label htmlFor={`${id}-amount`}>Amount</label>
                        <div className="play-unit">
                            <input
                                id={`${id}-amount`}
                                inputMode="numeric"
                                autoComplete="off"
                                maxLength={4}
                                value={text}
                                onChange={(event) =>
                                    setText(event.target.value)
                                }
                            />
                            <span>{kind === "percent" ? "%" : "min"}</span>
                        </div>
                    </div>
                    <div className="play-field">
                        <label htmlFor={`${id}-reason`}>Reason</label>
                        <input
                            id={`${id}-reason`}
                            maxLength={80}
                            autoComplete="off"
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                        />
                    </div>
                    <Action
                        tone="secondary"
                        label="Add to score"
                        runningLabel="Adding…"
                        running={running === "adjust"}
                        blocked={blocked ?? problem}
                        onRun={() => void add()}
                    />
                </div>
            ) : null}
        </>
    );
}

function StoppedTimes({ round, now }: { round: ScoredRound; now: number }) {
    const { pauses = [], moves = [] } = round;
    const late = round.exchanges.filter((exchange) =>
        isLate(exchange, round.finishedAt ?? now, stoppages(round)),
    );
    if (pauses.length + moves.length + late.length === 0) return null;
    return (
        <ul className="play-score__log play-muted small num">
            {pauses.map(({ startedAt, endedAt }) => (
                <li key={`pause-${startedAt}`}>
                    Rest from {clockTime(startedAt)}{" "}
                    {endedAt === undefined
                        ? "until now"
                        : `to ${clockTime(endedAt)}`}
                </li>
            ))}
            {moves.map(({ startedAt, endedAt }) => (
                <li key={`move-${startedAt}`}>
                    Move from {clockTime(startedAt)}{" "}
                    {endedAt === undefined
                        ? "until now"
                        : `to ${clockTime(endedAt)}`}
                </li>
            ))}
            {late.map(({ seq, reply }) => (
                <li key={`late-${seq}`}>
                    Question {seq}{" "}
                    {reply ? "was answered late" : "ran out of time"}. No draw.
                </li>
            ))}
        </ul>
    );
}

export function ScorePanel({
    round,
    roundNumber,
    now,
    blocked,
    running,
    onRun,
}: ScoreControls & {
    round: ScoredRound;
    roundNumber: number;
    now: number;
}) {
    const titleId = useId();
    const score = scoreOf(round, now);
    const over = round.finishedAt !== undefined;
    const paused = !over && isPaused(round.pauses);
    const adjustments = round.adjustments ?? [];

    return (
        <section
            className="play-section play-score"
            aria-labelledby={titleId}
            data-round={roundNumber}
        >
            <h3 id={titleId}>Round {roundNumber} score</h3>
            <dl className="play-score__sum num">
                <div>
                    <dt>Seeking time</dt>
                    <dd>{elapsed(score.raw)}</dd>
                </div>
                {score.rest > 0 ? (
                    <div>
                        <dt>
                            {round.moves?.length ? "Rests and moves" : "Rest"}
                        </dt>
                        <dd>{signed(-score.rest)}</dd>
                    </div>
                ) : null}
                {score.overdue > 0 ? (
                    <div>
                        <dt>Late answers</dt>
                        <dd>{signed(-score.overdue)}</dd>
                    </div>
                ) : null}
                {score.active !== score.raw ? (
                    <div>
                        <dt>Time that counts</dt>
                        <dd>{elapsed(score.active)}</dd>
                    </div>
                ) : null}
                {adjustments.map((entry) => {
                    const { seq, amount, reason, at, revoked } = entry;
                    const text = `${amountText(amount)} ${reason}`;
                    return (
                        <div key={seq} data-revoked={revoked ? "" : undefined}>
                            <dt>
                                <span className="play-score__reason">
                                    {text}
                                </span>
                                <span className="play-muted small">
                                    {who(entry)} · {clockTime(at)}
                                    {revoked
                                        ? ` · undone by ${who(revoked)} at ${clockTime(revoked.at)}`
                                        : ""}
                                </span>
                            </dt>
                            <dd>
                                {revoked
                                    ? "0:00"
                                    : signed(
                                          adjustmentMs(amount, score.active),
                                      )}
                                {revoked ? null : (
                                    <button
                                        type="button"
                                        className="secondary compact"
                                        aria-label={`Undo ${text}`}
                                        aria-disabled={
                                            blocked ? true : undefined
                                        }
                                        onClick={() => {
                                            if (blocked) return;
                                            void onRun(
                                                {
                                                    type: "revoke-adjustment",
                                                    roundNumber,
                                                    seq,
                                                },
                                                {
                                                    title: `Undo ${amountText(amount)}?`,
                                                    detail: `“${reason}” stops counting in round ${roundNumber}. It stays on the record as undone. To correct it, add the right one next.`,
                                                    confirm: "Undo",
                                                },
                                            );
                                        }}
                                    >
                                        Undo
                                    </button>
                                )}
                            </dd>
                        </div>
                    );
                })}
                <div className="play-score__final">
                    <dt>{over ? "Final time" : "Score so far"}</dt>
                    <dd>{elapsed(score.final)}</dd>
                </div>
            </dl>
            <StoppedTimes round={round} now={now} />
            <AdjustmentForm
                roundNumber={roundNumber}
                over={over}
                blocked={blocked}
                running={running}
                onRun={onRun}
            />
            {over || paused ? null : (
                <Action
                    tone="secondary"
                    label="Pause for a rest"
                    runningLabel="Pausing…"
                    running={running === "pause"}
                    blocked={blocked}
                    onRun={() =>
                        void onRun(
                            { type: "pause" },
                            {
                                title: "Pause the round?",
                                detail: "The clock stops for both teams. Nobody can ask or answer until someone resumes. Everyone picks up from the same place.",
                                confirm: "Pause",
                            },
                        )
                    }
                />
            )}
        </section>
    );
}

export function RoundStatus({
    view,
    pending,
    now,
    hiders,
    blocked,
    running,
    onRun,
}: ScoreControls & {
    view: TeamView;
    pending: ExchangeRecord | undefined;
    now: number;
    hiders: string;
}) {
    const pauses = stoppages(view);
    const late = pending && isLate(pending, now, pauses);
    const left = pending && remaining(replyTimeLeft(pending, now, pauses));
    const rest = view.pauses?.find((pause) => pause.endedAt === undefined);
    if (rest) {
        return (
            <section className="play-section play-status" data-paused="">
                <h2>Paused for a rest</h2>
                <p className="num">
                    The clock stopped at {clockTime(rest.startedAt)}. Nobody can
                    ask or answer until someone resumes.
                    {pending && !late
                        ? ` ${hiders} has ${left} left to answer question ${pending.seq}.`
                        : ""}
                </p>
                <Action
                    label="Resume the round"
                    runningLabel="Resuming…"
                    running={running === "resume"}
                    blocked={blocked}
                    onRun={() =>
                        void onRun(
                            { type: "resume" },
                            {
                                title: "Resume the round?",
                                detail: "The clock starts again for both teams. Check that everyone is back where they stopped.",
                                confirm: "Resume",
                            },
                        )
                    }
                />
            </section>
        );
    }
    if (!pending) return null;
    return (
        <p className="play-status__reply num" data-late={late ? "" : undefined}>
            {late ? (
                <>
                    <strong>Question {pending.seq} is overdue.</strong> The
                    score clock waits for the answer, and {hiders} skips the
                    draw.
                </>
            ) : (
                <>
                    <strong>{left}</strong> left to answer question{" "}
                    {pending.seq}
                </>
            )}
        </p>
    );
}

export function Standings({ view }: { view: TeamView }) {
    const titleId = useId();
    const best = bestRuns(view);
    if (!best.a && !best.b) return null;
    return (
        <section
            className="play-section play-score"
            aria-labelledby={titleId}
            data-standings=""
        >
            <h2 id={titleId}>Best single run</h2>
            <dl className="play-score__sum num">
                {(["a", "b"] as const).map((team) => {
                    const run = best[team];
                    return (
                        <div key={team}>
                            <dt>
                                {teamName(team)}
                                {run ? (
                                    <span className="play-muted small">
                                        Round {run.roundNumber}
                                    </span>
                                ) : null}
                            </dt>
                            <dd>{run ? elapsed(run.final) : "No run yet"}</dd>
                        </div>
                    );
                })}
            </dl>
            <p className="play-muted small">
                Final times after rests, moves, late answers, bonuses and
                penalties. Compare them once both teams have hidden the same
                number of times.
            </p>
        </section>
    );
}
