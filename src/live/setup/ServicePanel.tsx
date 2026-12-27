import "@/live/setup.css";
import "./service-panel.css";

import * as Dialog from "@radix-ui/react-dialog";
import * as L from "leaflet";
import { ChevronDown, ChevronLeft, ChevronUp, X } from "lucide-react";
import {
    type KeyboardEvent,
    useCallback,
    useDeferredValue,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import { useMap, useMapEvents } from "react-leaflet";

import type { Ring, StartStop } from "@/live/board";
import { GameMap, useMapFocus } from "@/live/GameMap";
import type { TransitLine } from "@/live/lines";
import type { PlayDay, SuggestionMethod } from "@/live/plan";
import { routeLabel } from "@/live/play/stops";
import { useBackToClose } from "@/live/session/useBackToClose";
import { formatCount, formatDate, sameRing } from "@/live/setup/draft";
import { formatRate, type HeatStop, heatStops } from "@/live/setup/heat";
import { HeatLayer } from "@/live/setup/HeatLayer";
import { type LineService, reachedByRun } from "@/live/setup/service";
import { loadServiceLines, tallyReach } from "@/live/setup/service-map";
import { requestService } from "@/live/setup/service-request";
import {
    describeReach,
    formatHours,
    reachCount,
    stopsByReach,
} from "@/live/setup/service-text";
import { describeHeat, HeatKey, HeatList } from "@/live/setup/ServiceHeat";
import { FrequencyKey, ReachKey } from "@/live/setup/ServiceKey";
import { FrequencyLayer, ReachLayer } from "@/live/setup/ServiceLayer";
import { LineList, LineStops, type Place } from "@/live/setup/ServiceLines";
import { Problem, useLoad, Waiting } from "@/live/setup/ServiceLoad";
import {
    type Origin,
    OriginPicker,
    ReachNotes,
    ReachResults,
} from "@/live/setup/ServiceReach";
import { OWN_ESCAPE } from "@/live/setup/ServiceSearch";
import { stopRadiusOnMap } from "@/live/stop-tiles";
import { StopGlyph } from "@/live/StopGlyph";
import {
    type Catalog,
    dateProblem,
    peekServiceDay,
    type TransitStop,
} from "@/live/transit";

type View =
    | { tab: "lines"; routeId: string | null }
    | { tab: "heat" }
    | { tab: "reach"; departure: number | null };
type Tab = View["tab"];

const TABS: { id: Tab; label: string; first: View }[] = [
    { id: "lines", label: "Lines", first: { tab: "lines", routeId: null } },
    { id: "heat", label: "Heatmap", first: { tab: "heat" } },
    { id: "reach", label: "Reach", first: { tab: "reach", departure: null } },
];
const NO_LINES: LineService[] = [];
const NO_SHAPES = new Map<string, TransitLine>();
const NO_IDS: ReadonlySet<string> = new Set();
const NO_STOPS: readonly TransitStop[] = [];
const TAP_REACH = 22;
const TRY_AGAIN =
    "Check your connection and try again. If that doesn’t help, reload the page.";

const headerDate = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
});

function useSame<T>(value: T, same: (a: T, b: T) => boolean): T {
    const held = useRef(value);
    if (held.current !== value && !same(held.current, value))
        held.current = value;
    return held.current;
}

const sameStops = (a: readonly TransitStop[], b: readonly TransitStop[]) =>
    a.length === b.length && a.every(({ id }, i) => id === b[i].id);

function ShowLine({ stops }: { stops: readonly L.LatLngLiteral[] }) {
    const map = useMap();
    useEffect(() => {
        const view = map.getBounds();
        if (stops.length > 0 && !stops.some((stop) => view.contains(stop)))
            map.fitBounds(L.latLngBounds([...stops]), {
                padding: [24, 24],
                animate: false,
            });
    }, [map, stops]);
    return null;
}

function TapStop<T extends Place>({
    stops,
    suggestedIds = NO_IDS,
    onStop,
}: {
    stops: readonly T[];
    suggestedIds?: ReadonlySet<string>;
    onStop: (stop: T | null) => void;
}) {
    const map = useMapEvents({
        click({ containerPoint }) {
            let nearest: T | null = null;
            let reach = TAP_REACH;
            let marker: T | null = null;
            let radius = stopRadiusOnMap(map);
            for (const stop of stops) {
                const gap = map
                    .latLngToContainerPoint(stop)
                    .distanceTo(containerPoint);
                if (gap <= reach) [nearest, reach] = [stop, gap];
                if (gap <= radius && suggestedIds.has(stop.id))
                    [marker, radius] = [stop, gap];
            }
            onStop(marker ?? nearest);
        },
    });
    return null;
}

/**
 * A read-only check of the schedule for one day's stops. Mount it to open it.
 * Escape and Back close an open line first and then call `onClose`.
 */
export function ServicePanel({
    catalog,
    day,
    boundary,
    stops,
    start,
    hidingMinutes,
    showHeat = false,
    suggestionMethod,
    onClose,
}: {
    catalog: Catalog;
    day: PlayDay;
    boundary: Ring;
    stops: readonly TransitStop[];
    start?: StartStop;
    hidingMinutes: number;
    showHeat?: boolean;
    suggestionMethod?: SuggestionMethod;
    onClose: () => void;
}) {
    const { date, startMinute, endMinute } = day;
    const border = useSame(boundary, sameRing);
    const hidingStops = useSame(stops, sameStops);
    const query = useMemo(
        () => ({
            date,
            startMinute,
            endMinute,
            boundary: border,
            hidingMinutes,
            feedVersion: catalog.feedVersion,
        }),
        [
            date,
            startMinute,
            endMinute,
            border,
            hidingMinutes,
            catalog.feedVersion,
        ],
    );

    const [view, setView] = useState<View>(
        showHeat ? { tab: "heat" } : { tab: "lines", routeId: null },
    );
    const [expanded, setExpanded] = useState(false);
    const [reachOpened, setReachOpened] = useState(false);
    const [trial, setTrial] = useState<Origin>();
    const [finalRun, setFinalRun] = useState(suggestionMethod === "fixed");
    const [located, setLocated] = useState<Place & { label?: string }>();
    const [focusRequest, focusOn] = useMapFocus();

    const covered = dateProblem(catalog, date) === null;
    const lineLoad = useLoad(
        useMemo(
            () =>
                covered
                    ? async (signal: AbortSignal) =>
                          (
                              await requestService(
                                  { ...query, stopIds: [] },
                                  signal,
                              )
                          ).lines
                    : null,
            [covered, query],
        ),
    );
    const lines = lineLoad.status === "ready" ? lineLoad.value : NO_LINES;
    const shapeLoad = useLoad(
        useMemo(
            () =>
                lines.length > 0
                    ? () => loadServiceLines(catalog, date, lines)
                    : null,
            [catalog, date, lines],
        ),
    );
    const shapes = shapeLoad.status === "ready" ? shapeLoad.value : NO_SHAPES;

    const showHeatmap =
        view.tab === "heat" && covered && lineLoad.status === "ready";
    const heat = useMemo(
        () =>
            showHeatmap
                ? heatStops(lines, catalog, query, shapes.values())
                : [],
        [showHeatmap, lines, shapes, catalog, query],
    );
    const suggested =
        suggestionMethod && view.tab !== "reach" ? hidingStops : NO_STOPS;
    const suggestedIds = useMemo(
        () => new Set(suggested.map(({ id }) => id)),
        [suggested],
    );
    const mapStops = useMemo(() => {
        if (!heat.length) return suggested;
        const otherStops = heat
            .filter(({ id }) => !suggestedIds.has(id))
            .map(({ route, ...stop }) => ({
                ...stop,
                mode: route.mode,
                routeIds: [route.id],
            }));
        return [...suggested, ...otherStops];
    }, [heat, suggested, suggestedIds]);

    const origin = trial ?? start;
    const { lat, lng, name, id: originId } = origin ?? {};
    const pin = useMemo(
        () =>
            lat !== undefined && lng !== undefined && name !== undefined
                ? { lat, lng, name, trial: originId !== start?.id }
                : undefined,
        [lat, lng, name, originId, start?.id],
    );
    const reachLoad = useLoad(
        useMemo(() => {
            if (
                !covered ||
                !reachOpened ||
                lat === undefined ||
                lng === undefined
            )
                return null;
            const stopIds = hidingStops.map(({ id }) => id);
            return async (signal: AbortSignal) => {
                const { rides, withRuns } = await requestService(
                    { ...query, stopIds, origin: { lat, lng } },
                    signal,
                );
                if (!rides || !withRuns)
                    throw new Error("The report has no reach");
                return { rides, withRuns };
            };
        }, [covered, reachOpened, query, hidingStops, lat, lng]),
    );
    const profiles = reachLoad.status === "ready" ? reachLoad.value : undefined;
    const profile = finalRun ? profiles?.withRuns : profiles?.rides;

    const line =
        view.tab === "lines"
            ? lines.find(({ routeId }) => routeId === view.routeId)
            : undefined;
    const route = line && catalog.routeById.get(line.routeId);
    const lineId = route?.id ?? null;
    const shape = lineId === null ? undefined : shapes.get(lineId);
    const departure = useMemo(() => {
        if (!profile || view.tab !== "reach") return null;
        const { startMinute, counts } = profile;
        if (counts.length === 1) return startMinute;
        const { departure } = view;
        return departure !== null && departure - startMinute in counts
            ? departure
            : null;
    }, [profile, view]);
    const reach = useMemo(
        () => profile && tallyReach(profile, null),
        [profile],
    );
    const shownReach = useMemo(
        () =>
            profile && departure !== null
                ? tallyReach(profile, departure)
                : reach,
        [profile, departure, reach],
    );
    const runOnlyIds = useMemo(
        () =>
            profiles && finalRun && departure !== null
                ? reachedByRun(profiles.rides, profiles.withRuns, departure)
                : NO_IDS,
        [profiles, finalRun, departure],
    );
    const hoursHit = (stopId: string) => reach?.hits.get(stopId) ?? 0;
    const byName = useMemo(() => {
        const { compare } = new Intl.Collator("en", { numeric: true });
        return [...hidingStops].sort((a, b) => compare(a.name, b.name));
    }, [hidingStops]);
    const reachGroups = useMemo(
        () => (shownReach ? stopsByReach(byName, shownReach, runOnlyIds) : []),
        [byName, shownReach, runOnlyIds],
    );
    const drawnReach = useDeferredValue(reachGroups);

    const catalogStops = useMemo(
        () => new Map<string, Place>(catalog.stops.map((s) => [s.id, s])),
        [catalog],
    );
    const placeOf = useCallback(
        (stopId: string) =>
            catalogStops.get(stopId) ??
            shape?.stops.find(({ id }) => id === stopId),
        [catalogStops, shape],
    );
    const lineStops = useMemo(
        () => line?.points.flatMap(({ stopId }) => placeOf(stopId) ?? []) ?? [],
        [line, placeOf],
    );
    const dayStops = useMemo(
        () =>
            covered && reachOpened ? peekServiceDay(catalog, date).stops : [],
        [covered, reachOpened, catalog, date],
    );
    const label =
        located?.label ??
        (located && reach && reachCount(hoursHit(located.id), reach.total));
    const points = useMemo(
        () => (located && label ? [{ ...located, label }] : undefined),
        [located, label],
    );

    const title = useRef<HTMLHeadingElement>(null);
    const lineTitle = useRef<HTMLHeadingElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const [opener] = useState(() => document.activeElement);
    const id = useId();
    const tabId = (tab: Tab) => `${id}-${tab}`;

    function show(next: View) {
        setLocated(undefined);
        setView(next);
        if (next.tab === "reach") setReachOpened(true);
    }
    const showAllLines = () => show({ tab: "lines", routeId: null });
    const back = () => (lineId === null ? onClose() : showAllLines());

    useBackToClose(true, onClose);
    useBackToClose(lineId !== null, showAllLines);

    const lastLine = useRef<string>(null);
    useEffect(() => {
        const onMap = document.activeElement?.closest(".game-map");
        if (lineId !== null) {
            if (!onMap) lineTitle.current?.focus({ preventScroll: true });
        } else if (lastLine.current !== null && !onMap) {
            list.current
                ?.querySelector<HTMLElement>(
                    `[data-route="${CSS.escape(lastLine.current)}"]`,
                )
                ?.focus({ preventScroll: true });
        }
        lastLine.current = lineId;
    }, [lineId]);

    function locate(place: Place, label?: string) {
        setLocated({ ...place, label });
        setExpanded(false);
        focusOn({ ...place, onlyIfOffscreen: true });
    }
    function locateHeat(stop: HeatStop | null) {
        if (!stop) return setLocated(undefined);
        locate(stop, formatRate(stop));
    }
    function locateReach(stop: TransitStop | null) {
        if (!stop || !reach) return setLocated(undefined);
        locate(stop);
    }

    const locatedHeat =
        located && view.tab === "heat"
            ? heat.find(({ id }) => id === located.id)
            : undefined;

    function retry(load: { retry: () => void }) {
        title.current?.focus({ preventScroll: true });
        load.retry();
    }

    function onTabKey(event: KeyboardEvent) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowRight" ? 1 : TABS.length - 1;
        const at = TABS.findIndex(({ id }) => id === view.tab);
        openTab(TABS[(at + step) % TABS.length]);
    }
    function openTab({ id, first }: (typeof TABS)[number]) {
        if (id !== view.tab) show(first);
        document.getElementById(tabId(id))?.focus();
    }

    const toggle = (
        <button
            type="button"
            className="icon-button panel-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? "Show more map" : "Show more details"}
            onClick={() => setExpanded(!expanded)}
        >
            {expanded ? (
                <ChevronDown aria-hidden size={20} />
            ) : (
                <ChevronUp aria-hidden size={20} />
            )}
        </button>
    );

    const outside = (
        <p className="empty">
            The RTD schedule here covers {formatDate(catalog.validFrom)} to{" "}
            {formatDate(catalog.validTo)}. This day is outside it.
        </p>
    );

    return (
        <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
            <Dialog.Portal>
                <Dialog.Content
                    className="setup service"
                    data-expanded={expanded ? "" : undefined}
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        title.current?.focus();
                    }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        if (opener instanceof HTMLElement)
                            opener.focus({ preventScroll: true });
                    }}
                    onEscapeKeyDown={(event) => {
                        event.preventDefault();
                        const { target } = event;
                        const ownEscape =
                            target instanceof Element &&
                            target.hasAttribute(OWN_ESCAPE);
                        if (!ownEscape) back();
                    }}
                >
                    <header className="setup-top">
                        <div className="setup-title">
                            <div>
                                <Dialog.Title asChild>
                                    <h1 ref={title} tabIndex={-1}>
                                        Check service
                                    </h1>
                                </Dialog.Title>
                                <Dialog.Description className="num">
                                    {headerDate.format(
                                        new Date(`${date}T12:00:00Z`),
                                    )}{" "}
                                    · {formatHours(day)} ·{" "}
                                    <span className="service-timer">
                                        {hidingMinutes} min to hide
                                    </span>
                                </Dialog.Description>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="secondary service-close"
                            aria-label="Close service check"
                            onClick={onClose}
                        >
                            <X aria-hidden size={20} />
                        </button>
                    </header>
                    <div className="setup-body">
                        <div className="setup-map">
                            <GameMap
                                boundary={border}
                                stops={mapStops}
                                possibleIds={suggestedIds}
                                excludedIds={NO_IDS}
                                start={pin}
                                points={points}
                                focusRequest={focusRequest}
                            >
                                {view.tab === "lines" ? (
                                    <>
                                        <FrequencyLayer
                                            lines={lines}
                                            shapes={shapes}
                                            boundary={border}
                                            suggestedIds={suggestedIds}
                                            selectedId={lineId}
                                            onSelect={(routeId) =>
                                                show({ tab: "lines", routeId })
                                            }
                                        />
                                        <ShowLine stops={lineStops} />
                                    </>
                                ) : view.tab === "heat" ? (
                                    <>
                                        <HeatLayer
                                            stops={heat}
                                            boundary={border}
                                        />
                                        <TapStop
                                            stops={heat}
                                            suggestedIds={suggestedIds}
                                            onStop={locateHeat}
                                        />
                                    </>
                                ) : (
                                    <>
                                        <ReachLayer groups={drawnReach} />
                                        <TapStop
                                            stops={hidingStops}
                                            onStop={locateReach}
                                        />
                                    </>
                                )}
                            </GameMap>
                            {suggested.length > 0 && (
                                <ul className="map-legend" aria-label="Map key">
                                    <li>
                                        {formatCount(suggested.length)} hiding{" "}
                                        {suggested.length === 1
                                            ? "stop"
                                            : "stops"}
                                    </li>
                                    <li>
                                        <StopGlyph mode="rail" />
                                        Rail
                                    </li>
                                    <li>
                                        <StopGlyph mode="bus" />
                                        Bus
                                    </li>
                                </ul>
                            )}
                        </div>
                        <div className="setup-panel">
                            <div className="panel-head">
                                {route ? (
                                    <div className="service-line">
                                        <button
                                            type="button"
                                            className="secondary compact"
                                            onClick={showAllLines}
                                        >
                                            <ChevronLeft
                                                aria-hidden
                                                size={18}
                                            />
                                            All lines
                                        </button>
                                        <h2 ref={lineTitle} tabIndex={-1}>
                                            {routeLabel(route)}
                                            <span className="sr-only">
                                                , {route.name}
                                            </span>
                                        </h2>
                                    </div>
                                ) : (
                                    <div
                                        className="tabs"
                                        role="tablist"
                                        aria-label="Service views"
                                    >
                                        {TABS.map((tab) => (
                                            <button
                                                key={tab.id}
                                                id={tabId(tab.id)}
                                                type="button"
                                                role="tab"
                                                className="tab"
                                                aria-selected={
                                                    view.tab === tab.id
                                                }
                                                aria-controls={`${tabId(tab.id)}-panel`}
                                                tabIndex={
                                                    view.tab === tab.id ? 0 : -1
                                                }
                                                onClick={() => openTab(tab)}
                                                onKeyDown={onTabKey}
                                            >
                                                {tab.label}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                {toggle}
                                {view.tab === "lines" ? (
                                    <FrequencyKey points={line?.points} />
                                ) : view.tab === "heat" ? (
                                    <HeatKey />
                                ) : reach ? (
                                    <ReachKey
                                        groups={reachGroups}
                                        departure={departure}
                                        departures={reach.total}
                                    />
                                ) : null}
                                {view.tab !== "lines" ? (
                                    <p
                                        className="service-located num"
                                        role="status"
                                    >
                                        {locatedHeat ? (
                                            <>
                                                <strong>
                                                    {locatedHeat.name}.
                                                </strong>{" "}
                                                {describeHeat(locatedHeat)}
                                            </>
                                        ) : located && reach ? (
                                            <>
                                                <strong>{located.name}.</strong>{" "}
                                                {describeReach(
                                                    hoursHit(located.id),
                                                    reach.total,
                                                    departure === null
                                                        ? undefined
                                                        : {
                                                              minute: departure,
                                                              reached:
                                                                  !!shownReach?.hits.get(
                                                                      located.id,
                                                                  ),
                                                              byRun: runOnlyIds.has(
                                                                  located.id,
                                                              ),
                                                          },
                                                )}
                                            </>
                                        ) : null}
                                    </p>
                                ) : null}
                            </div>
                            <div
                                ref={list}
                                className="panel-scroll"
                                id={`${tabId("lines")}-panel`}
                                role="tabpanel"
                                aria-labelledby={tabId("lines")}
                                data-hidden={
                                    view.tab !== "lines" || route
                                        ? ""
                                        : undefined
                                }
                            >
                                {!covered ? (
                                    outside
                                ) : lineLoad.status === "failed" ? (
                                    <Problem onRetry={() => retry(lineLoad)}>
                                        Couldn’t check these lines. {TRY_AGAIN}
                                    </Problem>
                                ) : lineLoad.status === "loading" ? (
                                    <Waiting>
                                        Reading RTD’s schedule for the day…
                                    </Waiting>
                                ) : (
                                    <>
                                        {shapeLoad.status === "failed" ? (
                                            <Problem
                                                onRetry={() => retry(shapeLoad)}
                                            >
                                                Couldn’t draw the lines on the
                                                map. You can still open each
                                                one.
                                            </Problem>
                                        ) : null}
                                        <LineList
                                            lines={lines}
                                            routeById={catalog.routeById}
                                            day={day}
                                            onOpen={(routeId) =>
                                                show({ tab: "lines", routeId })
                                            }
                                        />
                                    </>
                                )}
                            </div>
                            {line && route ? (
                                <div key={route.id} className="panel-scroll">
                                    {shapeLoad.status === "failed" ? (
                                        <Problem
                                            onRetry={() => retry(shapeLoad)}
                                        >
                                            Couldn’t draw this line on the map.
                                        </Problem>
                                    ) : shapeLoad.status === "ready" &&
                                      !shape ? (
                                        <p className="help">
                                            RTD’s data has no path to draw for
                                            this line.
                                        </p>
                                    ) : null}
                                    <LineStops
                                        line={line}
                                        route={route}
                                        placeOf={placeOf}
                                        day={day}
                                        locatedId={located?.id}
                                        drawn={shape !== undefined}
                                        onLocate={locate}
                                    />
                                </div>
                            ) : null}
                            <div
                                className="panel-scroll"
                                id={`${tabId("heat")}-panel`}
                                role="tabpanel"
                                aria-labelledby={tabId("heat")}
                                data-hidden={
                                    view.tab === "heat" ? undefined : ""
                                }
                            >
                                {!covered ? (
                                    outside
                                ) : lineLoad.status === "failed" ? (
                                    <Problem onRetry={() => retry(lineLoad)}>
                                        Couldn’t check these stops. {TRY_AGAIN}
                                    </Problem>
                                ) : lineLoad.status === "loading" ? (
                                    <Waiting>
                                        Reading RTD’s schedule for the day…
                                    </Waiting>
                                ) : (
                                    <>
                                        {shapeLoad.status === "failed" ? (
                                            <Problem
                                                onRetry={() => retry(shapeLoad)}
                                            >
                                                Couldn’t load the stops where
                                                RTD only picks up. The rest are
                                                here.
                                            </Problem>
                                        ) : null}
                                        <HeatList
                                            stops={heat}
                                            day={day}
                                            locatedId={located?.id}
                                            onLocate={locateHeat}
                                        />
                                    </>
                                )}
                            </div>
                            <div
                                className="panel-scroll"
                                id={`${tabId("reach")}-panel`}
                                role="tabpanel"
                                aria-labelledby={tabId("reach")}
                                data-hidden={
                                    view.tab === "reach" ? undefined : ""
                                }
                            >
                                {!covered ? (
                                    outside
                                ) : reachOpened && hidingStops.length === 0 ? (
                                    <p className="empty">
                                        Add hiding stops to your game first.
                                    </p>
                                ) : reachOpened ? (
                                    <>
                                        <OriginPicker
                                            origin={origin}
                                            start={start}
                                            stops={dayStops}
                                            routeById={catalog.routeById}
                                            onChoose={(next) => {
                                                setLocated(undefined);
                                                setTrial(
                                                    next.id === start?.id
                                                        ? undefined
                                                        : next,
                                                );
                                                focusOn({
                                                    ...next,
                                                    onlyIfOffscreen: true,
                                                });
                                            }}
                                        />
                                        {!origin ? null : reachLoad.status ===
                                          "failed" ? (
                                            <Problem
                                                onRetry={() => retry(reachLoad)}
                                            >
                                                Couldn’t check these trips.{" "}
                                                {TRY_AGAIN}
                                            </Problem>
                                        ) : !profiles || !reach ? (
                                            <Waiting>
                                                Trying every minute from{" "}
                                                {origin.name}…
                                            </Waiting>
                                        ) : (
                                            <ReachResults
                                                stops={byName}
                                                profiles={profiles}
                                                finalRun={finalRun}
                                                onFinalRun={setFinalRun}
                                                reach={reach}
                                                groups={reachGroups}
                                                day={day}
                                                hidingMinutes={hidingMinutes}
                                                departure={departure}
                                                onDeparture={(departure) =>
                                                    setView({
                                                        tab: "reach",
                                                        departure,
                                                    })
                                                }
                                                locatedId={located?.id}
                                                onLocate={locateReach}
                                            />
                                        )}
                                        <ReachNotes
                                            total={hidingStops.length}
                                        />
                                    </>
                                ) : null}
                            </div>
                        </div>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
