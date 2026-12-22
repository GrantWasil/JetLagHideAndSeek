import { useEffect, useState } from "react";

import { loadRoads, type Road, type RoadMode } from "@/live/setup/roads";

export type SnapMode = RoadMode | "manual";

export interface RoadsLoad {
    roads: readonly Road[] | null;
    status: "ready" | "loading" | "failed";
    retry: () => void;
}

/** Downloads the roads a snap mode needs while `active`. A late answer for another mode is ignored. */
export function useRoads(mode: SnapMode, active: boolean): RoadsLoad {
    const [answer, setAnswer] = useState<{
        mode: SnapMode;
        roads: readonly Road[] | null;
    }>();
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!active || mode === "manual") return;
        let stale = false;
        const settle = (roads: readonly Road[] | null) => {
            if (!stale) setAnswer({ mode, roads });
        };
        loadRoads(mode).then(settle, () => settle(null));
        return () => {
            stale = true;
            setAnswer((last) => (last?.roads ? last : undefined));
        };
    }, [active, mode, attempt]);

    const current = answer?.mode === mode ? answer : undefined;
    const ready = mode === "manual" || current?.roads;
    return {
        roads: current?.roads ?? null,
        status: ready ? "ready" : current ? "failed" : "loading",
        retry: () => setAttempt((count) => count + 1),
    };
}
