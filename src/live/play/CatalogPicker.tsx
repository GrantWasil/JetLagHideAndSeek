import * as Dialog from "@radix-ui/react-dialog";
import { BookOpen, X } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { SIZE_LABEL } from "@/live/setup/draft";

import {
    CATALOG,
    type CatalogContext,
    type CatalogGroup,
    prepare,
} from "./catalog";
import type { DraftFill } from "./draft";

export function CatalogPicker({
    context,
    editor,
    onPick,
}: {
    context: CatalogContext;
    editor: RefObject<HTMLDivElement | null>;
    onPick: (fill: DraftFill) => void;
}) {
    const picked = useRef(false);
    const [open, setOpen] = useState(false);
    const [group, setGroup] = useState<CatalogGroup>(CATALOG[0]);
    const size = context.board.setup.size;
    return (
        <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
                <button type="button" className="secondary tinted compact">
                    <BookOpen aria-hidden size={17} />
                    Official questions
                </button>
            </Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay className="live-overlay" />
                <Dialog.Content
                    className="live-dialog live-sheet play-catalog"
                    onCloseAutoFocus={(event) => {
                        if (!picked.current) return;
                        picked.current = false;
                        event.preventDefault();
                        editor.current?.focus({ preventScroll: true });
                        editor.current?.scrollIntoView({ block: "start" });
                    }}
                >
                    <div className="live-sheet-head">
                        <div>
                            <Dialog.Title className="live-dialog-title">
                                Official questions
                            </Dialog.Title>
                            <Dialog.Description className="live-muted">
                                {SIZE_LABEL[size]} game · Pick to edit
                            </Dialog.Description>
                        </div>
                        <Dialog.Close asChild>
                            <button
                                type="button"
                                className="icon-button"
                                aria-label="Close catalog"
                            >
                                <X aria-hidden size={20} />
                            </button>
                        </Dialog.Close>
                    </div>
                    <div
                        className="play-catalog__groups"
                        role="group"
                        aria-label="Question families"
                    >
                        {CATALOG.map((item) => (
                            <button
                                type="button"
                                key={item.id}
                                className="play-chip"
                                aria-pressed={group === item}
                                onClick={() => setGroup(item)}
                            >
                                {item.label}
                            </button>
                        ))}
                    </div>
                    <CatalogList
                        key={group.id}
                        group={group}
                        context={context}
                        onPick={(fill) => {
                            picked.current = true;
                            onPick(fill);
                            setOpen(false);
                        }}
                    />
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function CatalogList({
    group,
    context,
    onPick,
}: {
    group: CatalogGroup;
    context: CatalogContext;
    onPick: (fill: DraftFill) => void;
}) {
    const playable = [];
    const excluded = [];
    for (const entry of group.entries) {
        const choice = prepare(entry, context);
        if ("reason" in choice) {
            excluded.push(
                <li key={entry.id}>
                    <strong>{entry.label}</strong>
                    <span className="play-hint">{choice.reason}</span>
                </li>,
            );
            continue;
        }
        const { fill, note } = choice;
        const mode =
            fill.kind !== "manual"
                ? "Map"
                : fill.requestPhoto
                  ? "Photo"
                  : "Manual";
        playable.push(
            <li key={entry.id}>
                <button
                    type="button"
                    className="play-catalog__item"
                    onClick={() => onPick(fill)}
                >
                    <span>{entry.label}</span>
                    <span className="play-catalog__mode" data-mode={mode}>
                        {mode}
                    </span>
                    {note && <span className="play-catalog__note">{note}</span>}
                </button>
            </li>,
        );
    }
    return (
        <div className="play-catalog__body">
            {playable.length ? (
                <ul
                    className="play-catalog__list"
                    aria-label={`${group.label} questions`}
                >
                    {playable}
                </ul>
            ) : (
                <p className="play-hint">Tentacles start in Medium games.</p>
            )}
            {excluded.length > 0 && (
                <details className="play-round">
                    <summary>Unavailable ({excluded.length})</summary>
                    <ul className="play-catalog__out">{excluded}</ul>
                </details>
            )}
            <p className="play-hint">
                Map answers can rule out zones. Manual and photo answers stay in
                History without changing the map.
            </p>
        </div>
    );
}
