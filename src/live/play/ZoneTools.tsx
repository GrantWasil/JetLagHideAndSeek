import { useState } from "react";

import { type BoardStop, HIDING_MINUTES } from "@/live/board";
import type { CommandType, MoveRecord } from "@/live/protocol";

import { clockTime } from "./clock";
import { parseMiles } from "./draft";
import { formatRadius } from "./stops";
import { Action } from "./ui";

export function MovingNote({
    move,
    hiders,
    seekers,
    hider,
    locked,
    leftStop,
}: {
    move: MoveRecord;
    hiders: string;
    seekers: string;
    hider: boolean;
    locked: boolean;
    leftStop: BoardStop | undefined;
}) {
    return (
        <section className="play-section" aria-labelledby="moving-title">
            <h2 id="moving-title">
                {locked
                    ? "New stop locked"
                    : hider
                      ? "You’re moving"
                      : `${hiders} is moving`}
            </h2>
            {locked ? (
                <p>
                    {seekers} can’t see your lock. Seeking and scoring resume
                    automatically when the countdown ends.
                </p>
            ) : hider ? (
                <p>
                    You left {leftStop?.name ?? "your old stop"}. Discard your
                    hand. Tell {seekers} that stop yourself. The app doesn’t
                    show it to them. Lock a different stop when you arrive.
                    Locking early won’t shorten the countdown.
                </p>
            ) : (
                <p>
                    Stay where you are. Wait until the countdown ends and{" "}
                    {hiders} locks a new stop. Earlier answers no longer apply,
                    so every stop is possible again. {hiders} will tell you the
                    stop they left.
                </p>
            )}
            <p className="play-muted small num">
                Started {clockTime(move.startedAt)} · countdown ends{" "}
                {clockTime(move.deadline)}
            </p>
        </section>
    );
}

export function SmallZoneNote({
    radiusMiles,
    hiders,
}: {
    radiusMiles: number;
    hiders: string;
}) {
    return (
        <p className="play-muted small">
            {hiders}’s zone is now {formatRadius(radiusMiles)}. Your map uses
            that size for new questions. Earlier answers keep the size they had.
        </p>
    );
}

export function ZoneTools({
    radiusMiles,
    fullMiles,
    blocked,
    moveBlocked,
    running,
    onMove,
    onResize,
}: {
    radiusMiles: number;
    fullMiles: number;
    blocked: string | null;
    moveBlocked: string | null;
    running: CommandType | null;
    onMove: (minutes: number) => void;
    onResize: (miles: number) => void;
}) {
    const small = radiusMiles < fullMiles;
    const [duration, setDuration] = useState("");
    const minutes = Number(duration);
    const timeProblem =
        /^\d+$/.test(duration.trim()) &&
        minutes >= HIDING_MINUTES.min &&
        minutes <= HIDING_MINUTES.max
            ? null
            : `Enter the Move time from your card (${HIDING_MINUTES.min}–${HIDING_MINUTES.max} minutes).`;
    const [text, setText] = useState(String(radiusMiles / 2));
    const miles = parseMiles(text);
    const problem =
        miles === null || miles > fullMiles
            ? `Enter miles above 0 and up to ${fullMiles}.`
            : miles === radiusMiles
              ? "Your zone is already that size."
              : null;
    return (
        <details className="play-round">
            <summary>Cards that change your zone</summary>
            <div className="play-zone-tools">
                <p className="play-muted small">
                    <strong>Move</strong> lets you leave for a new stop. Check
                    your card for its cost and time.
                </p>
                <div className="play-field">
                    <label htmlFor="move-time">Move time on your card</label>
                    <div className="play-unit">
                        <input
                            id="move-time"
                            inputMode="numeric"
                            autoComplete="off"
                            value={duration}
                            onChange={(event) =>
                                setDuration(event.target.value)
                            }
                        />
                        <span>min</span>
                    </div>
                </div>
                <Action
                    tone="secondary"
                    label="Play Move"
                    runningLabel="Starting…"
                    running={running === "move"}
                    blocked={blocked ?? moveBlocked ?? timeProblem}
                    onRun={() => onMove(minutes)}
                />
                <div className="play-field">
                    <label htmlFor="zone-miles">Zone radius</label>
                    <div className="play-unit">
                        <input
                            id="zone-miles"
                            inputMode="decimal"
                            autoComplete="off"
                            value={text}
                            aria-invalid={problem !== null}
                            aria-describedby="zone-help"
                            onChange={(event) => setText(event.target.value)}
                        />
                        <span>mi</span>
                    </div>
                    <p className="play-muted small" id="zone-help">
                        {small
                            ? `Your zone is ${formatRadius(radiusMiles)}. Enter ${fullMiles} to go back to full size.`
                            : "Tiny Home halves your zone. Use the size on your card."}
                    </p>
                </div>
                <Action
                    tone="secondary"
                    label="Change zone"
                    runningLabel="Changing…"
                    running={running === "resize-zone"}
                    blocked={blocked ?? problem}
                    onRun={() => {
                        if (miles !== null) onResize(miles);
                    }}
                />
            </div>
        </details>
    );
}
