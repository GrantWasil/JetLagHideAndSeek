import { useEffect, useMemo, useState } from "react";

import { createBoard, type Setup, starterSetup } from "@/live/board";
import { GameMap } from "@/live/GameMap";
import { SetupScreen } from "@/live/SetupScreen";
import { type Catalog, parseCatalog } from "@/live/transit";

interface PlayLog {
    selectedId: string;
    stops: string[];
    points: { lat: number; lng: number }[];
}

declare global {
    interface Window {
        liveSetup?: { created: Setup[]; joins: number; play?: PlayLog };
    }
}

/** GameMap as a play screen would use it, on a Small board. */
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
    window.liveSetup = window.liveSetup ?? { created: [], joins: 0 };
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
                focus={focus}
            />
        </div>
    );
}

/** Stands in for src/live/App.tsx in the setup end-to-end build. */
export default function App() {
    const [catalog, setCatalog] = useState<Catalog>();
    const params = new URLSearchParams(window.location.search);
    window.liveSetup ??= { created: [], joins: 0 };

    useEffect(() => {
        fetch("/live/rtd.json")
            .then((response) => response.json())
            .then((json) => setCatalog(parseCatalog(json)));
    }, []);

    if (!catalog) return <p>Loading schedule</p>;
    if (params.has("play")) return <PlayMap catalog={catalog} />;
    return (
        <SetupScreen
            catalog={catalog}
            creating={params.has("creating")}
            error={params.get("error") ?? undefined}
            onCreate={(setup) => window.liveSetup?.created.push(setup)}
            onJoin={() => {
                if (window.liveSetup) window.liveSetup.joins += 1;
            }}
        />
    );
}
