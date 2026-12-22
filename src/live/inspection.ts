import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";

import { loadLine, type TransitLine } from "@/live/lines";
import type { Catalog, TransitRoute, TransitStop } from "@/live/transit";

/** What a stop means in this game. Only "in" is a place to hide. */
export type StopState = "in" | "ruledOut" | "excluded" | "out";

export interface MapLine {
    route: TransitRoute;
    /** RTD's paths and stops for the date, once they have loaded. */
    full?: TransitLine;
    stops: readonly TransitStop[];
    stateOf: (id: string) => StopState;
}

export interface Inspected {
    stop: TransitStop;
    routeId?: string;
}

/** Shows a stop's only line, or keeps the line on the map if this stop is on it too. */
export function inspectStop(
    current: Inspected | undefined,
    stop: TransitStop,
): Inspected {
    const { routeIds } = stop;
    const routeId =
        routeIds.length === 1
            ? routeIds[0]
            : routeIds.find((id) => id === current?.routeId);
    return { stop, routeId };
}

type LineLoad = { routeId: string; full?: TransitLine };

function useLine(query: {
    feedVersion: string;
    date: string;
    catalog?: Catalog;
    routeId?: string;
}) {
    const { feedVersion, date, catalog, routeId } = query;
    const [load, setLoad] = useState<LineLoad>();
    const [attempt, retry] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        setLoad(undefined);
        if (!routeId) return;
        let live = true;
        loadLine({ feedVersion, date, catalog, routeId }).then(
            (full) => {
                if (live) setLoad({ routeId, full });
            },
            () => {
                if (live) setLoad({ routeId });
            },
        );
        return () => {
            live = false;
        };
    }, [feedVersion, date, catalog, routeId, attempt]);
    const done = load?.routeId === routeId ? load : undefined;
    return {
        full: done?.full,
        failed: done !== undefined && !done.full,
        retry,
    };
}

export type Inspection = ReturnType<typeof useInspection>;

/**
 * The stop and the line one player is looking at. It stays on this phone and
 * closes when `scope` changes, so it never carries over to another task.
 */
export function useInspection({
    feedVersion,
    date,
    catalog,
    stopById,
    routeById,
    stateOf,
    scope,
}: {
    feedVersion: string;
    date: string;
    catalog?: Catalog;
    stopById: ReadonlyMap<string, TransitStop>;
    routeById: ReadonlyMap<string, TransitRoute>;
    stateOf: (id: string) => StopState;
    scope: string;
}) {
    const [current, setCurrent] = useState<Inspected>();
    const opener = useRef<Element>(null);
    const open = current !== undefined;
    const route = current?.routeId ? routeById.get(current.routeId) : undefined;
    const { full, failed, retry } = useLine({
        feedVersion,
        date,
        catalog,
        routeId: route?.id,
    });
    const stops = useMemo<TransitStop[]>(() => {
        if (!route) return [];
        if (!full)
            return [...stopById.values()].filter((stop) =>
                stop.routeIds.includes(route.id),
            );
        return full.stops.map(
            (stop) =>
                stopById.get(stop.id) ?? {
                    ...stop,
                    mode: route.mode,
                    routeIds: [route.id],
                },
        );
    }, [route, full, stopById]);
    const line = useMemo<MapLine | undefined>(
        () => route && { route, full, stops, stateOf },
        [route, full, stops, stateOf],
    );

    const close = useCallback(() => setCurrent(undefined), []);
    const dismiss = useCallback(() => {
        close();
        const from = opener.current;
        // Focusing a text field again would open the phone's keyboard.
        if (!(from instanceof HTMLElement) || from instanceof HTMLInputElement)
            return;
        requestAnimationFrame(() => from.focus({ preventScroll: true }));
    }, [close]);

    useEffect(() => close, [close, scope]);

    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            dismiss();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, dismiss]);

    return {
        stop: current?.stop,
        line,
        failed,
        retry,
        inspect(stop: TransitStop) {
            if (!open) opener.current = document.activeElement;
            setCurrent((now) => inspectStop(now, stop));
        },
        toggleLine(routeId: string) {
            setCurrent(
                (now) =>
                    now && {
                        ...now,
                        routeId: now.routeId === routeId ? undefined : routeId,
                    },
            );
        },
        close,
        dismiss,
    };
}
