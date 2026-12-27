import "@/live/session.css";

import * as Dialog from "@radix-ui/react-dialog";
import { LoaderCircle, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import type { Board } from "@/live/board";
import {
    createDayBoard,
    type DayInput,
    type DayRef,
    isDayCurrent,
    type PlayDay,
} from "@/live/plan";
import type { RoundScreenProps } from "@/live/screen";
import { useBackToClose } from "@/live/session/useBackToClose";
import {
    type DayDraft,
    DayFields,
    draftDay,
    validDay,
} from "@/live/setup/DayFields";
import { DayReview } from "@/live/setup/DayReview";
import { ServicePanel } from "@/live/setup/ServicePanel";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

import {
    changedElsewhere,
    type DatedView,
    dayError,
    dayName,
    nextPlayDay,
    saveReview,
    storedRemovalWarning,
} from "./days";

type Step =
    | { at: "form" | "confirm" }
    | { at: "review"; day: PlayDay; stopIds?: string[] };

function useSchedule(
    loadDayBoard: RoundScreenProps["loadDayBoard"],
    key?: string,
) {
    const [catalog, setCatalog] = useState<Catalog | null>();
    const [saved, setSaved] = useState<Board | null>();
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        fetch(CATALOG_PATH, { cache: "no-cache", signal })
            .then((response) => {
                if (!response.ok) throw new Error("Schedule unavailable");
                return response.json();
            })
            .then(parseCatalog)
            .catch(() => null)
            .then((schedule) => {
                if (!signal.aborted) setCatalog(schedule);
            });
        if (key) {
            loadDayBoard(key, signal)
                .catch(() => null)
                .then((board) => {
                    if (!signal.aborted) setSaved(board);
                });
        }
        return () => controller.abort();
    }, [attempt, key, loadDayBoard]);
    function retry() {
        setCatalog(undefined);
        setSaved(undefined);
        setAttempt((n) => n + 1);
    }
    return { catalog, saved, retry };
}

export function DayEditor({
    view,
    target,
    blocked,
    onCommand,
    loadDayBoard,
    onClose,
}: {
    view: DatedView;
    target: DayRef | null;
    blocked: string | null;
    onCommand: RoundScreenProps["onCommand"];
    loadDayBoard: RoundScreenProps["loadDayBoard"];
    onClose: (saved?: PlayDay) => void;
}) {
    const { plan } = view;
    const { template, suggestion } = plan;
    const savedKey = suggestion?.start === "spaced" ? target?.key : undefined;
    const { catalog, saved, retry } = useSchedule(loadDayBoard, savedKey);
    const [step, setStep] = useState<Step>({ at: "form" });
    const [edited, setEdited] = useState<DayDraft>();
    const form = useRef<HTMLFormElement>(null);
    useBackToClose(true, onClose);

    const draft =
        edited ?? (catalog && draftDay(target ?? nextPlayDay(plan, catalog)));
    const conflict = changedElsewhere(plan, target);
    const errorIn = (value: DayDraft) =>
        catalog ? dayError(plan, target, value, catalog) : undefined;
    const day = draft && !errorIn(draft) && validDay(draft);
    const removal = day ? storedRemovalWarning(view, [day]) : undefined;
    const needsSaved = savedKey !== undefined && draft?.date === target?.date;
    const loadingSaved = Boolean(catalog) && needsSaved && saved === undefined;
    const loadError =
        catalog === null
            ? "The RTD schedule didn’t load. Check your connection and try again."
            : needsSaved && saved === null
              ? "Your saved stops didn’t load. Try again or choose another date."
              : null;

    async function save(day: DayInput) {
        if (!catalog) return;
        const { stopIds } = day;
        const made = createDayBoard(catalog, template, day, suggestion);
        if (!made.ok) return;
        setStep({ at: "confirm" });
        const confirmed = await onCommand(
            {
                type: "save-day",
                day,
                ...(target && { replaces: target.date }),
                expectedPlanVersion: plan.version,
                feedVersion: catalog.feedVersion,
            },
            saveReview(view, target, day, made.board.stops.length),
        );
        if (confirmed) onClose(day);
        else setStep({ at: "review", day, stopIds });
    }

    if (step.at === "confirm") return null;
    if (step.at === "review" && catalog) {
        const problem = conflict ?? errorIn(draftDay(step.day)) ?? blocked;
        return (
            <DayReview
                catalog={catalog}
                template={template}
                suggestion={suggestion}
                days={[step.day]}
                firstStopIds={step.stopIds}
                scheduleChanged={
                    saved?.setup.date === step.day.date &&
                    saved.feedVersion !== catalog.feedVersion
                }
                purpose="settings"
                disabled={Boolean(problem)}
                error={problem ?? undefined}
                onBack={() => setStep({ at: "form" })}
                onApprove={([day]) => void save(day)}
                renderService={(day, board, onCloseService) => (
                    <ServicePanel
                        catalog={catalog}
                        day={day}
                        boundary={board.setup.boundary}
                        stops={board.stops}
                        start={board.startStop}
                        hidingMinutes={board.setup.hidingMinutes}
                        initialFinalRun={suggestion?.start === "fixed"}
                        onClose={onCloseService}
                    />
                )}
            />
        );
    }

    function next(event: FormEvent) {
        event.preventDefault();
        if (!catalog || !day || conflict || loadError || loadingSaved) {
            form.current
                ?.querySelector<HTMLElement>("[aria-invalid=true]")
                ?.focus();
            return;
        }
        const stopIds =
            saved &&
            saved.setup.date === day.date &&
            isDayCurrent(catalog, plan, saved)
                ? saved.stops.map((stop) => stop.id)
                : undefined;
        setStep({ at: "review", day, stopIds });
    }

    return (
        <Dialog.Root open onOpenChange={() => onClose()}>
            <Dialog.Portal>
                <Dialog.Overlay className="live-overlay" />
                <Dialog.Content
                    className="live-dialog live-sheet"
                    onCloseAutoFocus={(event) => event.preventDefault()}
                >
                    <div className="live-sheet-head">
                        <div>
                            <Dialog.Title className="live-dialog-title">
                                {target
                                    ? `Change ${dayName(target.date)}`
                                    : "Add a day"}
                            </Dialog.Title>
                            <Dialog.Description className="live-muted">
                                You’ll review its stops, then confirm.
                            </Dialog.Description>
                        </div>
                        <Dialog.Close asChild>
                            <button
                                type="button"
                                className="icon-button"
                                aria-label="Close"
                            >
                                <X size={20} aria-hidden />
                            </button>
                        </Dialog.Close>
                    </div>
                    <form
                        ref={form}
                        className="live-sheet-body"
                        noValidate
                        onSubmit={next}
                    >
                        {conflict ? (
                            <p
                                className="live-message"
                                data-tone="danger"
                                role="alert"
                            >
                                {conflict}
                            </p>
                        ) : null}
                        {catalog && draft ? (
                            <DayFields
                                value={draft}
                                onChange={setEdited}
                                min={catalog.validFrom}
                                max={catalog.validTo}
                                index={1}
                                primary
                                error={errorIn(draft)}
                            />
                        ) : catalog === undefined ? (
                            <p className="live-loading" role="status">
                                <LoaderCircle
                                    className="spin"
                                    size={20}
                                    aria-hidden
                                />
                                Loading the RTD schedule…
                            </p>
                        ) : null}
                        {loadingSaved && (
                            <p className="live-loading" role="status">
                                Loading saved stops…
                            </p>
                        )}
                        {loadError && (
                            <p
                                className="live-message"
                                data-tone="danger"
                                role="alert"
                            >
                                {loadError}
                            </p>
                        )}
                        {removal ? (
                            <p
                                className="live-message"
                                data-tone="warning"
                                role="status"
                            >
                                {removal}
                            </p>
                        ) : null}
                        <div className="live-dialog-actions">
                            <Dialog.Close asChild>
                                <button type="button" className="secondary">
                                    Cancel
                                </button>
                            </Dialog.Close>
                            {loadError ? (
                                <button
                                    type="button"
                                    className="primary"
                                    onClick={retry}
                                >
                                    Try again
                                </button>
                            ) : (
                                <button
                                    type="submit"
                                    className="primary"
                                    disabled={!catalog || loadingSaved}
                                >
                                    Review stops
                                </button>
                            )}
                        </div>
                    </form>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
