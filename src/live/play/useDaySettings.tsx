import { type ReactNode, useState } from "react";

import type { DayRef } from "@/live/plan";
import type { RoundScreenProps } from "@/live/screen";

import { DayEditor } from "./DayEditor";
import { type DatedView, dayName, removeReview } from "./days";
import type { DayActions } from "./PlayDays";

function focusDays(id: string) {
    setTimeout(() => {
        const opener = document.getElementById(id);
        (opener ?? document.getElementById("play-days-title"))?.focus();
    });
}

export function useDaySettings(
    view: DatedView | null,
    blocked: string | null,
    {
        onCommand,
        loadDayBoard,
    }: Pick<RoundScreenProps, "onCommand" | "loadDayBoard">,
): { actions: DayActions; editor: ReactNode } {
    const [editing, setEditing] = useState<{ target: DayRef | null }>();
    const [done, setDone] = useState<{ text: string; version: number }>();

    function finish(date: string, result: string) {
        if (!view) return;
        const text = `${dayName(date)} is ${result}.`;
        setDone({ text, version: view.plan.version });
        focusDays("play-days-title");
    }

    function edit(target: DayRef | null) {
        setDone(undefined);
        setEditing({ target });
    }

    async function remove(day: DayRef) {
        if (!view) return;
        setDone(undefined);
        const removed = await onCommand(
            {
                type: "remove-day",
                date: day.date,
                expectedPlanVersion: view.plan.version,
            },
            removeReview(view, day),
        );
        if (removed) finish(day.date, "removed");
    }

    const waiting = done && view?.plan.version === done.version;
    return {
        actions: {
            done: done
                ? `${done.text}${waiting ? " Updating the list…" : ""}`
                : null,
            add: () => edit(null),
            change: edit,
            remove: (day) => void remove(day),
        },
        editor: view && editing && (
            <DayEditor
                view={view}
                target={editing.target}
                blocked={blocked}
                onCommand={onCommand}
                loadDayBoard={loadDayBoard}
                onClose={(saved) => {
                    setEditing(undefined);
                    if (saved) finish(saved.date, "saved");
                    else
                        focusDays(
                            editing.target
                                ? `play-day-${editing.target.date}`
                                : "play-day-add",
                        );
                }}
            />
        ),
    };
}
