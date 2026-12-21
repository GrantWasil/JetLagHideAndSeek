import { Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { searchRoutes, type TransitRoute } from "@/live/transit";

function byCode(a: TransitRoute, b: TransitRoute): number {
    return a.code.localeCompare(b.code, "en", { numeric: true });
}

export function RoutePicker({
    routes,
    chosen,
    counts,
    inactive,
    onToggle,
    onNone,
    children,
}: {
    routes: readonly TransitRoute[];
    chosen: ReadonlySet<string>;
    counts: ReadonlyMap<string, number>;
    inactive: ReadonlySet<string>;
    onToggle: (ids: string[], on: boolean) => void;
    onNone: () => void;
    children?: ReactNode;
}) {
    const [query, setQuery] = useState("");
    const sorted = useMemo(() => [...routes].sort(byCode), [routes]);
    const shown = useMemo(() => searchRoutes(sorted, query), [sorted, query]);
    const groups = (["rail", "bus"] as const).map((mode) => {
        const all = sorted.filter((route) => route.mode === mode);
        const active = all.filter((route) => !inactive.has(route.id));
        const on = active.filter((route) => chosen.has(route.id)).length;
        return {
            mode,
            ids: all.map((route) => route.id),
            on,
            total: active.length,
            full: active.length > 0 && on === active.length,
            shown: shown.filter((route) => route.mode === mode),
        };
    });

    return (
        <div className="route-picker">
            <label className="search-field">
                <Search aria-hidden size={18} />
                <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Route number or name, like 15 or Colfax"
                    aria-label="Search routes"
                    autoComplete="off"
                    enterKeyHint="search"
                />
            </label>
            <div
                className="chip-row"
                role="group"
                aria-label="Choose many routes"
            >
                {groups.map((group) => (
                    <button
                        key={group.mode}
                        type="button"
                        className="chip"
                        aria-pressed={group.full}
                        disabled={group.total === 0}
                        onClick={() => onToggle(group.ids, !group.full)}
                    >
                        {group.mode === "rail" ? "All rail" : "All bus"}
                        <span className="num">
                            {group.on}/{group.total}
                        </span>
                    </button>
                ))}
                <button
                    type="button"
                    className="chip"
                    onClick={onNone}
                    disabled={chosen.size === 0}
                >
                    None
                </button>
            </div>
            {children}
            {groups.map((group) =>
                group.shown.length > 0 ? (
                    <section key={group.mode} className="route-group">
                        <h2>
                            {group.mode === "rail"
                                ? "Rail lines"
                                : "Bus routes"}
                            <span aria-hidden="true">Stops inside</span>
                        </h2>
                        <ul>
                            {group.shown.map((route) => (
                                <li key={route.id}>
                                    <label className="route-row">
                                        <input
                                            type="checkbox"
                                            checked={chosen.has(route.id)}
                                            onChange={(event) =>
                                                onToggle(
                                                    [route.id],
                                                    event.target.checked,
                                                )
                                            }
                                        />
                                        <span
                                            className="route-code"
                                            style={{
                                                ["--route" as string]: `#${route.color || "566475"}`,
                                            }}
                                        >
                                            {route.code}
                                        </span>
                                        <span className="route-name">
                                            {route.name}
                                            {inactive.has(route.id) ? (
                                                <span className="route-warning">
                                                    No service on this date
                                                </span>
                                            ) : null}
                                        </span>
                                        <span className="route-count num">
                                            {counts.get(route.id) ?? 0}
                                            <span className="sr-only">
                                                {" "}
                                                stops inside the border
                                            </span>
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    </section>
                ) : null,
            )}
            {shown.length === 0 ? (
                <p className="empty">No route matches that search.</p>
            ) : null}
        </div>
    );
}
