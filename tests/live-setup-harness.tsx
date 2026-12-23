import "@/live/session.css";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import {
    createBoard,
    previewBoard,
    type Setup,
    starterSetup,
} from "@/live/board";
import { Confirmation } from "@/live/Confirmation";
import { GameMap } from "@/live/GameMap";
import { createDayBoard, type PlanInput } from "@/live/plan";
import { Confirmer } from "@/live/session/confirm";
import { createReview } from "@/live/session/operations";
import { SetupScreen } from "@/live/SetupScreen";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

interface PlayLog {
    selectedId: string;
    stops: string[];
    points: { lat: number; lng: number }[];
}

export interface CreateLog {
    setup: Setup;
    publicName: string;
    plan: PlanInput;
}

interface SetupLog {
    /** The first day's board setup, after its approved stops. */
    created: Setup[];
    /** Exactly what SetupScreen passed to onCreate. */
    requests: CreateLog[];
    joins: number;
    games: number;
    play?: PlayLog;
}

declare global {
    interface Window {
        liveSetup?: SetupLog;
    }
}

const emptyLog = (): SetupLog => ({
    created: [],
    requests: [],
    joins: 0,
    games: 0,
});

function PlayMap({ catalog }: { catalog: Catalog }) {
    const board = useMemo(() => {
        const result = createBoard(
            catalog,
            starterSetup(catalog, "small", "2026-12-21"),
        );
        if (!result.ok) throw new Error("starter board failed");
        return result.board;
    }, [catalog]);
    const selected = board.stops[0];
    const possibleIds = useMemo(
        () =>
            new Set(
                board.stops
                    .slice(0, board.stops.length / 2)
                    .map((stop) => stop.id),
            ),
        [board],
    );
    const [focus] = useState({ lat: selected.lat, lng: selected.lng });
    window.liveSetup ??= emptyLog();
    window.liveSetup.play ??= {
        selectedId: selected.id,
        stops: [],
        points: [],
    };
    const log = window.liveSetup.play;
    const away = { lat: selected.lat + 0.01, lng: selected.lng + 0.01 };

    return (
        <div style={{ position: "fixed", inset: 0 }}>
            <GameMap
                boundary={board.setup.boundary}
                stops={board.stops}
                possibleIds={possibleIds}
                selectedId={selected.id}
                radiusMiles={0.25}
                onStop={(stop) => log.stops.push(stop.id)}
                onPoint={(point) => log.points.push(point)}
                points={[{ ...away, label: "Seekers <b>here</b>" }]}
                circles={[{ ...away, miles: 0.5 }]}
                lines={[[away, { lat: selected.lat, lng: selected.lng }]]}
                preview
                focusRequest={focus}
            />
        </div>
    );
}

export default function App() {
    const [catalog, setCatalog] = useState<Catalog>();
    const params = new URLSearchParams(window.location.search);
    window.liveSetup ??= emptyLog();
    const log = window.liveSetup;
    const confirmer = useMemo(() => new Confirmer(), []);
    const dialog = useSyncExternalStore(
        confirmer.subscribe,
        confirmer.getState,
    );

    useEffect(() => {
        fetch(CATALOG_PATH)
            .then((response) => response.json())
            .then((json) => setCatalog(parseCatalog(json)));
    }, []);

    if (!catalog) return <p>Loading schedule</p>;
    if (params.has("play")) return <PlayMap catalog={catalog} />;

    function firstDaySetup({ setup, plan }: CreateLog): Setup {
        const result = createDayBoard(
            catalog!,
            setup,
            plan.days[0],
            plan.suggestion,
        );
        if (!result.ok) throw new Error(JSON.stringify(result.issues));
        return result.board.setup;
    }

    return (
        <>
            <SetupScreen
                catalog={catalog}
                creating={params.has("creating")}
                error={params.get("error") ?? undefined}
                onCreate={(setup, options) => {
                    if (!options) throw new Error("expected a plan");
                    const request = { setup, ...options };
                    const first = firstDaySetup(request);
                    const record = () => {
                        log.requests.push(request);
                        log.created.push(first);
                    };
                    if (!params.has("confirm")) return record();
                    void confirmer.ask({
                        review: createReview(
                            first,
                            previewBoard(catalog, first),
                        ),
                        run: async () => {
                            record();
                            return { kind: "done" };
                        },
                    });
                }}
                onJoin={() => {
                    log.joins += 1;
                }}
                onGames={
                    params.has("games")
                        ? () => {
                              log.games += 1;
                          }
                        : undefined
                }
            />
            <Confirmation
                dialog={dialog}
                offline={false}
                onConfirm={() => void confirmer.confirm()}
                onCancel={() => confirmer.cancel()}
            />
        </>
    );
}
