import * as Dialog from "@radix-ui/react-dialog";
import { BookOpen, X } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { drawText, removed } from "@/live/inquiry";
import type { ExchangeRecord } from "@/live/protocol";
import type { DraftFill } from "@/live/questionBook";
import { SIZE_LABEL } from "@/live/setup/draft";

import {
    CATALOG,
    type CatalogContext,
    type CatalogGroup,
    prepare,
} from "./catalog";

export function CatalogPicker({
    context,
    editor,
    onPick,
    exchanges,
}: {
    context: CatalogContext;
    editor: RefObject<HTMLDivElement | null>;
    exchanges: readonly ExchangeRecord[];
    onPick: (fill: DraftFill, id: string) => void;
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
                        exchanges={exchanges}
                        onPick={(fill, id) => {
                            picked.current = true;
                            onPick(fill, id);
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
    exchanges,
}: {
    group: CatalogGroup;
    context: CatalogContext;
    exchanges: readonly ExchangeRecord[];
    onPick: (fill: DraftFill, id: string) => void;
}) {
    const playable = [];
    const excluded = [];
    for (const entry of group.entries) {
        const choice = removed(exchanges, entry.id)
            ? { reason: "Removed for this round." }
            : prepare(entry, context);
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
                    onClick={() => onPick(fill, entry.id)}
                >
                    <span>{entry.label}</span>
                    <span className="play-catalog__mode" data-mode={mode}>
                        {mode}
                    </span>
                    <span className="play-catalog__note">
                        {drawText(entry.id, exchanges)}
                        {note && ` · ${note}`}
                    </span>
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
                <p className="play-hint">
                    {group.id === "tentacles" &&
                    context.board.setup.size === "small"
                        ? "Tentacles start in Medium games."
                        : "No available questions in this family."}
                </p>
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
