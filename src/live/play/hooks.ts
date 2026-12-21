import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { type Analysis, createAnalysis, loadAnalysis } from "@/live/analysis";
import type { Board } from "@/live/board";
import { type AreaSet, loadAreas } from "@/live/geography";

import {
    PHOTO_PROBLEM_TEXT,
    PhotoError,
    type PreparedPhoto,
    preparePhoto,
} from "./photo";

export type DataStatus = "loading" | "ready" | "failed";

export function useAnalysis(board: Board): {
    analysis: Analysis;
    areas: AreaSet | undefined;
    status: DataStatus;
    retry: () => void;
} {
    const core = useMemo(() => createAnalysis(board), [board]);
    const [loaded, setLoaded] = useState<{
        analysis: Analysis;
        areas: AreaSet;
    }>();
    const [status, setStatus] = useState<DataStatus>("loading");
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let live = true;
        setStatus("loading");
        Promise.all([loadAnalysis(board), loadAreas()]).then(
            ([analysis, areas]) => {
                if (!live) return;
                setLoaded({ analysis, areas });
                setStatus("ready");
            },
            () => {
                if (live) setStatus("failed");
            },
        );
        return () => {
            live = false;
        };
    }, [board, attempt]);

    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return {
        analysis: loaded?.analysis ?? core,
        areas: loaded?.areas,
        status,
        retry,
    };
}

export interface Fix {
    lat: number;
    lng: number;
    accuracyMeters: number;
}

export type Locating =
    | { state: "idle" }
    | { state: "asking" }
    | { state: "found"; fix: Fix }
    | { state: "failed"; message: string };

export function useLocate(): [Locating, () => Promise<Fix | null>, () => void] {
    const [locating, setLocating] = useState<Locating>({ state: "idle" });
    const locate = useCallback(
        () =>
            new Promise<Fix | null>((resolve) => {
                if (!("geolocation" in navigator)) {
                    setLocating({
                        state: "failed",
                        message:
                            "This browser can't share a location. Use the map or the stop list.",
                    });
                    resolve(null);
                    return;
                }
                setLocating({ state: "asking" });
                navigator.geolocation.getCurrentPosition(
                    ({ coords }) => {
                        const fix = {
                            lat: coords.latitude,
                            lng: coords.longitude,
                            accuracyMeters: coords.accuracy,
                        };
                        setLocating({ state: "found", fix });
                        resolve(fix);
                    },
                    (error) => {
                        setLocating({
                            state: "failed",
                            message:
                                error.code === error.PERMISSION_DENIED
                                    ? "Location is off for this site. Use the map or the stop list instead."
                                    : "Couldn't find your location. Use the map or the stop list instead.",
                        });
                        resolve(null);
                    },
                    {
                        enableHighAccuracy: true,
                        timeout: 20_000,
                        maximumAge: 0,
                    },
                );
            }),
        [],
    );
    const forget = useCallback(() => setLocating({ state: "idle" }), []);
    return [locating, locate, forget];
}

export function formatAccuracy(meters: number): string {
    return meters >= 1000
        ? `±${(meters / 1609.344).toFixed(1)} mi`
        : `±${Math.round(meters)} m`;
}

export interface PhotoDraft {
    photo: PreparedPhoto | null;
    working: boolean;
    error: string | null;
    choose: (file: File) => void;
    clear: () => void;
}

export function usePhotoDraft(): PhotoDraft {
    const [photo, setPhoto] = useState<PreparedPhoto | null>(null);
    const [working, setWorking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const latest = useRef(0);

    useEffect(() => {
        if (!photo) return;
        return () => URL.revokeObjectURL(photo.url);
    }, [photo]);

    const choose = useCallback((file: File) => {
        const attempt = ++latest.current;
        setWorking(true);
        setError(null);
        preparePhoto(file).then(
            (prepared) => {
                if (attempt !== latest.current) {
                    URL.revokeObjectURL(prepared.url);
                    return;
                }
                setPhoto(prepared);
                setWorking(false);
            },
            (problem: unknown) => {
                if (attempt !== latest.current) return;
                setWorking(false);
                setError(
                    problem instanceof PhotoError
                        ? problem.message
                        : PHOTO_PROBLEM_TEXT.undecodable,
                );
            },
        );
    }, []);

    const clear = useCallback(() => {
        latest.current++;
        setPhoto(null);
        setWorking(false);
        setError(null);
    }, []);

    return { photo, working, error, choose, clear };
}
