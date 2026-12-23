import "@/live/session.css";

import * as Dialog from "@radix-ui/react-dialog";
import { LoaderCircle, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import {
    createDayBoard,
    type DayInput,
    type DayRef,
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
} from "./days";

/**
 * The review closes while the confirmation is open. With both open, Escape
 * closes the review and Safari keeps focus in it. `stopIds` brings the same
 * review back after a cancel.
 */
type Step =
    | { at: "form" | "confirm" }
    | { at: "review"; day: PlayDay; stopIds?: string[] };

/**
 * A closing layer steps back in history. Opening the next one before that
 * lands would make a later Back leave the game.
 */
function historyAt(layer: unknown): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(done, 1_000);
        function done() {
            clearTimeout(timer);
            window.removeEventListener("popstate", check);
            resolve();
        }
        function check() {
            if (history.state?.liveLayer === layer) done();
        }
        window.addEventListener("popstate", check);
        check();
    });
}

function useSchedule() {
    const [catalog, setCatalog] = useState<Catalog>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setFailed(false);
        fetch(CATALOG_PATH, { cache: "no-cache", signal: controller.signal })
            .then((response) => {
                if (!response.ok) throw new Error("Schedule unavailable");
                return response.json();
            })
            .then((raw) => setCatalog(parseCatalog(raw)))
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [attempt]);
    return { catalog, failed, retry: () => setAttempt((n) => n + 1) };
}

export function DayEditor({
    view,
    target,
    blocked,
    onCommand,
    onClose,
}: {
    view: DatedView;
    /** The day to replace, or null to add one. */
    target: DayRef | null;
    blocked: string | null;
    onCommand: RoundScreenProps["onCommand"];
    onClose: (saved?: PlayDay) => void;
}) {
    const { plan } = view;
    const { template, suggestion } = plan;
    const { catalog, failed, retry } = useSchedule();
    const [step, setStep] = useState<Step>({ at: "form" });
    const [edited, setEdited] = useState<DayDraft>();
    const form = useRef<HTMLFormElement>(null);
    const formLayer = useRef<unknown>(undefined);
    useBackToClose(true, onClose);
    useEffect(() => {
        formLayer.current = history.state?.liveLayer;
    }, []);

    const draft =
        edited ?? (catalog && draftDay(target ?? nextPlayDay(plan, catalog)));
    const conflict = changedElsewhere(plan, target);
    const errorIn = (value: DayDraft) =>
        catalog && dayError(plan, target, value, catalog);

    async function save(day: DayInput) {
        if (!catalog) return;
        const { stopIds } = day;
        const made = createDayBoard(catalog, template, day, suggestion);
        if (!made.ok) return;
        setStep({ at: "confirm" });
        await historyAt(formLayer.current);
        const saved = await onCommand(
            {
                type: "save-day",
                day,
                ...(target && { replaces: target.date }),
                expectedPlanVersion: plan.version,
                feedVersion: catalog.feedVersion,
            },
            saveReview(view, target, day, made.board.stops.length),
        );
        await historyAt(formLayer.current);
        if (saved) onClose(day);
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
                        onClose={onCloseService}
                    />
                )}
            />
        );
    }

    function next(event: FormEvent) {
        event.preventDefault();
        const day = draft && !errorIn(draft) && validDay(draft);
        if (day && !conflict) setStep({ at: "review", day });
        else
            form.current
                ?.querySelector<HTMLElement>("[aria-invalid=true]")
                ?.focus();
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
                        ) : failed ? (
                            <p
                                className="live-message"
                                data-tone="danger"
                                role="alert"
                            >
                                The RTD schedule didn’t load. Check your
                                connection and try again.
                            </p>
                        ) : (
                            <p className="live-loading" role="status">
                                <LoaderCircle
                                    className="spin"
                                    size={20}
                                    aria-hidden
                                />
                                Loading the RTD schedule…
                            </p>
                        )}
                        <div className="live-dialog-actions">
                            <Dialog.Close asChild>
                                <button type="button" className="secondary">
                                    Cancel
                                </button>
                            </Dialog.Close>
                            {failed ? (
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
                                    disabled={!catalog}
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
