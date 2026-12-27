import { ExternalLink, LoaderCircle, Search } from "lucide-react";
import {
    type ReactNode,
    useDeferredValue,
    useId,
    useMemo,
    useState,
} from "react";

import type { BoardStop } from "@/live/board";
import { StopGlyph } from "@/live/StopGlyph";

import { type RouteIndex, searchStops, stopMeta } from "./stops";

export function Out({ href, children }: { href: string; children: ReactNode }) {
    const external = href.startsWith("http");
    return (
        <a
            href={href}
            {...(external && { target: "_blank", rel: "noopener noreferrer" })}
        >
            {children}
            {external ? <ExternalLink aria-hidden size={13} /> : null}
        </a>
    );
}

export function Action({
    label,
    blocked,
    running = false,
    runningLabel,
    tone = "primary",
    onRun,
}: {
    label: string;
    blocked?: string | null;
    running?: boolean;
    runningLabel?: string;
    tone?: "primary" | "secondary";
    onRun: () => void;
}) {
    const reasonId = useId();
    return (
        <div className="play-action">
            {blocked ? (
                <p className="play-why" id={reasonId}>
                    {blocked}
                </p>
            ) : null}
            <button
                type="button"
                className={tone}
                aria-disabled={blocked || running ? true : undefined}
                data-blocked={blocked ? "" : undefined}
                aria-describedby={blocked ? reasonId : undefined}
                onClick={() => {
                    if (!blocked && !running) onRun();
                }}
            >
                {running ? (
                    <>
                        <LoaderCircle aria-hidden size={18} className="spin" />
                        {runningLabel ?? label}
                    </>
                ) : (
                    label
                )}
            </button>
        </div>
    );
}

export function StopLine({
    stop,
    routes,
    extra,
}: {
    stop: BoardStop;
    routes: RouteIndex;
    extra?: ReactNode;
}) {
    return (
        <span className="play-stop">
            <StopGlyph mode={stop.mode} />
            <span>
                <span className="play-stop__name">{stop.name}</span>
                <span className="play-stop__meta">
                    {stopMeta(stop, routes)}
                </span>
                {extra}
            </span>
        </span>
    );
}

export function StopSearch({
    stops,
    routes,
    label,
    placeholder = "Stop name or route, like Union or W",
    selectedId,
    onPick,
    extra,
}: {
    stops: readonly BoardStop[];
    routes: RouteIndex;
    label: string;
    placeholder?: string;
    selectedId?: string;
    onPick: (stop: BoardStop) => void;
    extra?: (stop: BoardStop) => ReactNode;
}) {
    const [query, setQuery] = useState("");
    const deferred = useDeferredValue(query);
    const results = useMemo(
        () => searchStops(stops, routes, deferred),
        [stops, routes, deferred],
    );
    return (
        <div className="play-search">
            <label className="play-search__field">
                <Search aria-hidden size={18} />
                <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={placeholder}
                    aria-label={label}
                    autoComplete="off"
                    enterKeyHint="search"
                />
            </label>
            {query.trim() && results.length === 0 ? (
                <p className="play-muted">No stop in the game matches that.</p>
            ) : null}
            {results.length > 0 ? (
                <StopList
                    stops={results}
                    routes={routes}
                    selectedId={selectedId}
                    onPick={onPick}
                    extra={extra}
                    label={`${label}: results`}
                />
            ) : null}
        </div>
    );
}

export function StopList({
    stops,
    routes,
    selectedId,
    onPick,
    extra,
    label,
}: {
    stops: readonly BoardStop[];
    routes: RouteIndex;
    selectedId?: string;
    onPick: (stop: BoardStop) => void;
    extra?: (stop: BoardStop) => ReactNode;
    label: string;
}) {
    return (
        <ul className="play-stops" aria-label={label}>
            {stops.map((stop) => (
                <li key={stop.id}>
                    <button
                        type="button"
                        className="play-stops__item"
                        aria-pressed={
                            selectedId === undefined
                                ? undefined
                                : stop.id === selectedId
                        }
                        onClick={(event) => {
                            event.currentTarget.focus({ preventScroll: true });
                            onPick(stop);
                        }}
                    >
                        <StopLine
                            stop={stop}
                            routes={routes}
                            extra={extra?.(stop)}
                        />
                    </button>
                </li>
            ))}
        </ul>
    );
}

export function Choices<T extends string>({
    legend,
    options,
    value,
    onChange,
    name,
}: {
    legend: string;
    options: readonly { id: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
    name: string;
}) {
    return (
        <fieldset className="play-choices">
            <legend>{legend}</legend>
            <div className="play-choices__row">
                {options.map((option) => (
                    <label key={option.id}>
                        <input
                            type="radio"
                            name={name}
                            value={option.id}
                            checked={value === option.id}
                            onChange={() => onChange(option.id)}
                        />
                        <span>{option.label}</span>
                    </label>
                ))}
            </div>
        </fieldset>
    );
}
