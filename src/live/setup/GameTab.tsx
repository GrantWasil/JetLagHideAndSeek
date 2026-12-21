import { ExternalLink, PenLine, Pentagon } from "lucide-react";
import { useMemo } from "react";

import { type Fit, SIZE_GUIDANCE, starterSetup } from "@/live/board";
import type { EditorMode } from "@/live/setup/border";
import {
    type Custom,
    type FieldErrors,
    formatArea,
    formatCount,
    formatDate,
    type SetupAction,
    type SetupState,
    SIZE_LABEL,
} from "@/live/setup/draft";
import type { Catalog } from "@/live/transit";

const LOST_TEXT: Record<Custom, string> = {
    border: "your border",
    routes: "your route choices",
    exclusions: "your excluded stops",
    timing: "your hiding time and radius",
};
const REFERENCES = [
    {
        href: "https://store.nebula.tv/products/jet-lag-the-game-hide-and-seek-transit-game",
        label: "Game editions",
    },
    {
        href: "https://jqchong.github.io/jet-lag/docs/setting_up_your_map/choosing_a_transit_system",
        label: "Choosing a transit system",
    },
    {
        href: "https://jqchong.github.io/jet-lag/docs/quick_start_guide/round_start",
        label: "Round start",
    },
    {
        href: "https://jqchong.github.io/jet-lag/docs/quick_start_guide/hiding_zones",
        label: "Hiding zones",
    },
    {
        href: "https://jetlag.denull.ru/en/rules/",
        label: "Mile and kilometer rules",
    },
];
const GTFS_URL =
    "https://www.rtd-denver.com/open-records/open-spatial-information/gtfs";
const ALERTS_URL = "https://www.rtd-denver.com/service-alerts";

function sentenceList(items: string[]): string {
    if (items.length <= 1) return items.join("");
    return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function ExternalLinkItem({
    href,
    children,
}: {
    href: string;
    children: string;
}) {
    return (
        <li>
            <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
                <ExternalLink aria-hidden size={14} />
            </a>
        </li>
    );
}

function NumberField({
    field,
    label,
    unit,
    decimal,
    value,
    error,
    onChange,
}: {
    field: "hidingMinutes" | "radiusMiles";
    label: string;
    unit: string;
    decimal: boolean;
    value: string;
    error?: string;
    onChange: (value: string) => void;
}) {
    const id = `setup-${field}`;
    return (
        <div className="field">
            <label htmlFor={id}>{label}</label>
            <div className="unit-input">
                <input
                    id={id}
                    type="text"
                    inputMode={decimal ? "decimal" : "numeric"}
                    autoComplete="off"
                    value={value}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-help` : undefined}
                    onChange={(event) => onChange(event.target.value)}
                />
                <span aria-hidden="true">{unit}</span>
            </div>
            {error ? (
                <p id={`${id}-help`} className="error">
                    {error}
                </p>
            ) : null}
        </div>
    );
}

export function GameTab({
    catalog,
    state,
    errors,
    fit,
    edgeCount,
    onReviewEdge,
    dispatch,
    onBorder,
}: {
    catalog: Catalog;
    state: SetupState;
    errors: FieldErrors;
    fit: Fit | null;
    edgeCount: number;
    onReviewEdge: () => void;
    dispatch: (action: SetupAction) => void;
    onBorder: (mode: EditorMode, trigger: HTMLButtonElement) => void;
}) {
    const { draft, replaced } = state;
    const sizeLabel = SIZE_LABEL[draft.size];
    const guide = SIZE_GUIDANCE[draft.size];
    const isCustomBorder = useMemo(
        () =>
            JSON.stringify(draft.boundary) !==
            JSON.stringify(
                starterSetup(catalog, draft.size, state.serviceDate).boundary,
            ),
        [catalog, draft.boundary, draft.size, state.serviceDate],
    );

    return (
        <div className="game-tab">
            <fieldset className="field">
                <legend>Size</legend>
                <div className="segmented">
                    {(["small", "medium"] as const).map((size) => (
                        <label key={size}>
                            <input
                                type="radio"
                                name="setup-size"
                                value={size}
                                checked={draft.size === size}
                                onChange={() =>
                                    dispatch({ type: "size", size })
                                }
                            />
                            <span>{SIZE_LABEL[size]}</span>
                        </label>
                    ))}
                </div>
                {replaced ? (
                    <div className="notice" role="status">
                        <p>
                            Switched to {sizeLabel}. Replaced{" "}
                            {sentenceList(
                                replaced.lost.map((item) => LOST_TEXT[item]),
                            )}{" "}
                            with the {sizeLabel} preset.
                        </p>
                        <button
                            type="button"
                            className="secondary compact"
                            onClick={() => dispatch({ type: "undoSize" })}
                        >
                            Undo
                        </button>
                    </div>
                ) : (
                    <p className="help">
                        Small starts with rail. Medium adds bus route 0.
                    </p>
                )}
            </fieldset>

            <div className="field">
                <label htmlFor="setup-date">Game date</label>
                <input
                    id="setup-date"
                    type="date"
                    value={draft.date}
                    min={catalog.validFrom}
                    max={catalog.validTo}
                    aria-invalid={errors.date ? true : undefined}
                    aria-describedby="setup-date-help"
                    onChange={(event) =>
                        dispatch({ type: "date", date: event.target.value })
                    }
                />
                <p
                    id="setup-date-help"
                    className={errors.date ? "error" : "help"}
                >
                    {errors.date ??
                        `${formatDate(draft.date, true)} schedule. RTD data covers ${formatDate(catalog.validFrom)} to ${formatDate(catalog.validTo)}.`}
                </p>
            </div>

            <div className="field-pair">
                <NumberField
                    field="hidingMinutes"
                    label="Hiding time"
                    unit="min"
                    decimal={false}
                    value={draft.hidingMinutes}
                    error={errors.hidingMinutes}
                    onChange={(value) =>
                        dispatch({ type: "hidingMinutes", value })
                    }
                />
                <NumberField
                    field="radiusMiles"
                    label="Zone radius"
                    unit="mi"
                    decimal
                    value={draft.radiusMiles}
                    error={errors.radiusMiles}
                    onChange={(value) =>
                        dispatch({ type: "radiusMiles", value })
                    }
                />
            </div>
            <p className="help">
                Check your edition. The guides use 0.25 mi or 0.5 km (about 0.31
                mi). Tap a stop to see its zone.
            </p>

            <div className="field">
                <h2 className="field-title">Border</h2>
                <p className="help num">
                    {formatArea(fit?.areaSqMi ?? 0)} sq mi ·{" "}
                    {draft.boundary.length - 1} points ·{" "}
                    {isCustomBorder ? "Custom" : `${sizeLabel} preset`}
                </p>
                <div className="button-row">
                    <button
                        type="button"
                        className="secondary"
                        onClick={(event) =>
                            onBorder("edit", event.currentTarget)
                        }
                    >
                        <PenLine aria-hidden size={18} />
                        Edit border
                    </button>
                    <button
                        type="button"
                        className="secondary"
                        onClick={(event) =>
                            onBorder("draw", event.currentTarget)
                        }
                    >
                        <Pentagon aria-hidden size={18} />
                        Draw border
                    </button>
                </div>
                {edgeCount > 0 && (
                    <button
                        type="button"
                        className="secondary compact"
                        onClick={onReviewEdge}
                    >
                        Review {formatCount(edgeCount)}{" "}
                        {edgeCount === 1 ? "zone" : "zones"} at the border
                    </button>
                )}
            </div>

            <section className="guide" aria-labelledby="guide-title">
                <h2 id="guide-title" className="field-title">
                    {sizeLabel} guide
                </h2>
                <dl className="guide__rows num">
                    <div className={`is-${fit?.stops ?? "below"}`}>
                        <dt>Stops</dt>
                        <dd>{formatCount(fit?.counts.total ?? 0)}</dd>
                        <dd>
                            Guide {guide.stops[0]}–{guide.stops[1]}
                        </dd>
                    </div>
                    <div className={`is-${fit?.area ?? "below"}`}>
                        <dt>Area</dt>
                        <dd>{formatArea(fit?.areaSqMi ?? 0)} sq mi</dd>
                        <dd>
                            Guide {formatCount(guide.areaSqMi[0])}–
                            {formatCount(guide.areaSqMi[1])}
                        </dd>
                    </div>
                </dl>
                <p className="help">
                    These ranges are suggestions. Check how far hiders can
                    travel from your starting point in the time allowed.
                </p>
                <ul className="links">
                    {REFERENCES.map((link) => (
                        <ExternalLinkItem key={link.href} href={link.href}>
                            {link.label}
                        </ExternalLinkItem>
                    ))}
                </ul>
            </section>

            <section className="source" aria-labelledby="source-title">
                <h2 id="source-title" className="field-title">
                    Schedule
                </h2>
                <p className="help">
                    Stops come from RTD’s published schedule for the game date.
                    Check RTD alerts for detours, closures and delays. This app
                    is independent of RTD.
                </p>
                <ul className="links">
                    <ExternalLinkItem href={GTFS_URL}>
                        RTD schedule data (GTFS)
                    </ExternalLinkItem>
                    <ExternalLinkItem href={ALERTS_URL}>
                        RTD service alerts
                    </ExternalLinkItem>
                </ul>
            </section>
        </div>
    );
}
