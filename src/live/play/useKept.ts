import { useRef, useState } from "react";

import type { TeamView } from "@/live/protocol";

import type { Notice, RoundNotice } from "./notices";

export type Tab = "play" | "plan" | "history" | "game";

/** What a phone keeps when the round moves to another day's board. */
export function useKept(view: TeamView) {
    const [tab, setTab] = useState<Tab>("play");
    const [latest, setLatest] = useState<RoundNotice | null>(null);
    const [own, setOwn] = useState<Notice | null>(null);
    const [pickedDate, pickDate] = useState<string>();
    const previous = useRef(view);
    const trialCount = useRef(0);
    return {
        tab,
        setTab,
        latest,
        setLatest,
        own,
        setOwn,
        pickedDate,
        pickDate,
        previous,
        trialCount,
    };
}
