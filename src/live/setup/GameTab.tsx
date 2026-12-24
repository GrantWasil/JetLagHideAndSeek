import { ExternalLink, MapPinned, TrainFront } from "lucide-react";
import type { ReactNode } from "react";

import { type Fit, type Size, SIZE_GUIDANCE } from "@/live/board";
import {
    type Custom,
    formatArea,
    formatCount,
    SIZE_LABEL,
} from "@/live/setup/draft";
import {
    type FieldProblem,
    type GameAction,
    type GameDraft,
    NAME_FIELD,
} from "@/live/setup/game-draft";
import { GameDays } from "@/live/setup/GameDays";
import { StartStar } from "@/live/StartStar";
import type { Catalog } from "@/live/transit";

const LOST_TEXT: Record<Custom, string> = {
    border: "your border",
    routes: "your route choices",
    exclusions: "your excluded stops",
    suggestion: "your suggested stops",
    timing: "your hiding time and radius",
};
const REFERENCES = [
    { href: "/guide/", label: "Game day guide" },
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

export const NAME_DAYS = "setup-name-days";

export function sentenceList(items: string[]): string {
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

function NameField({
    value,
    error,
    onChange,
}: {
    value: string;
    error?: string;
    onChange: (value: string) => void;
}) {
    return (
        <div className="field">
            <label htmlFor={NAME_FIELD}>Public game name</label>
            <input
                id={NAME_FIELD}
                type="text"
                autoComplete="off"
                autoCapitalize="words"
                value={value}
                aria-invalid={error ? true : undefined}
                aria-describedby={`${NAME_FIELD}-help`}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => onChange(event.target.value)}
            />
            <p id={`${NAME_FIELD}-help`} className={error ? "error" : "help"}>
                {error ??
                    "Anyone can see the name and status. You can’t rename it later. Joining requires a team link."}
            </p>
        </div>
    );
}

export function GameTab({
    catalog,
    game,
    problems,
    fit,
    dispatch,
    onPlan,
    onSuggest,
    onService,
    onReviewAgain,
    children,
}: {
    catalog: Catalog;
    game: GameDraft;
    problems: readonly FieldProblem[];
    fit: Fit | null;
    dispatch: (action: GameAction) => void;
    onPlan: () => void;
    onSuggest: () => void;
    onService: () => void;
    onReviewAgain: () => void;
    children: ReactNode;
}) {
    const { draft, replaced } = game.setup;
    const sizeLabel = SIZE_LABEL[draft.size];
    const errorIn = (fieldId: string) =>
        problems.find((problem) => problem.fieldId === fieldId)?.text;
    return (
        <div className="game-tab">
            <div className="field size-field">
                <div className="size-row">
                    <fieldset className="field">
                        <legend className="sr-only">Size</legend>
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
                    </fieldset>
                    <button
                        type="button"
                        className="secondary tinted"
                        id="setup-plan"
                        aria-describedby="setup-plan-help"
                        onClick={onPlan}
                    >
                        <StartStar />
                        Plan from start
                    </button>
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
                ) : null}
            </div>

            <div className="field">
                <div className="button-row setup-actions">
                    {children}
                    <button
                        type="button"
                        className="secondary tinted"
                        onClick={onSuggest}
                    >
                        <MapPinned aria-hidden size={18} />
                        Suggest stops
                    </button>
                    <button
                        type="button"
                        className="secondary"
                        id="setup-service"
                        onClick={onService}
                    >
                        <TrainFront aria-hidden size={18} />
                        Check service
                    </button>
                </div>
                <p className="help" id="setup-plan-help">
                    Plan from start finds stops you can reach and draws a border
                    around them.
                </p>
                {draft.startStopId ? null : (
                    <p className="help">
                        You can also tap a stop on the map, then Use as start.
                        Both teams see the star. A start is optional.
                    </p>
                )}
                <p className="help">
                    Use RTD schedules to suggest up to{" "}
                    {SIZE_GUIDANCE[draft.size].stops[1]} hiding stops, or check
                    how often lines run.
                </p>
            </div>

            <div
                className="field name-days"
                id={NAME_DAYS}
                role="group"
                aria-label="Name and days"
                tabIndex={-1}
            >
                <NameField
                    value={game.name}
                    error={errorIn(NAME_FIELD)}
                    onChange={(name) => dispatch({ type: "name", name })}
                />

                <GameDays
                    catalog={catalog}
                    game={game}
                    problems={problems}
                    dispatch={dispatch}
                    onReviewAgain={onReviewAgain}
                />
            </div>

            <div className="field-pair">
                <NumberField
                    field="hidingMinutes"
                    label="Hiding time"
                    unit="min"
                    decimal={false}
                    value={draft.hidingMinutes}
                    error={errorIn("setup-hidingMinutes")}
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
                    error={errorIn("setup-radiusMiles")}
                    onChange={(value) =>
                        dispatch({ type: "radiusMiles", value })
                    }
                />
            </div>
            <p className="help">
                Check your edition. The guides use 0.25 mi or 0.5 km (about 0.31
                mi). Tap a stop to see its zone.
            </p>

            <SizeGuide size={draft.size} fit={fit} />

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

export function SizeGuide({ size, fit }: { size: Size; fit: Fit | null }) {
    const guide = SIZE_GUIDANCE[size];
    const sizeLabel = SIZE_LABEL[size];
    return (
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
                These ranges are suggestions. Check how far hiders can travel
                from your starting point in the time allowed.
            </p>
            <p className="help">
                Small starts with rail. Medium adds bus route 0.
            </p>
            <ul className="links">
                {REFERENCES.map((link) => (
                    <ExternalLinkItem key={link.href} href={link.href}>
                        {link.label}
                    </ExternalLinkItem>
                ))}
            </ul>
        </section>
    );
}
