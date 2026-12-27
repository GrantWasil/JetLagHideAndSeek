import * as Dialog from "@radix-ui/react-dialog";
import { ScrollText, X } from "lucide-react";
import { useState } from "react";

import type { Board } from "@/live/board";
import { useBackToClose } from "@/live/session/useBackToClose";

import { RulesPage } from "./RulesPage";

export function RulesSheet({ board }: { board: Board }) {
    const [open, setOpen] = useState(false);
    useBackToClose(open, () => setOpen(false));
    return (
        <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
                <button type="button" className="secondary tinted">
                    <ScrollText aria-hidden size={18} />
                    Read the rules
                </button>
            </Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay className="live-overlay" />
                <Dialog.Content className="live-dialog live-sheet rules-sheet">
                    <div className="live-sheet-head">
                        <div>
                            <Dialog.Title className="live-dialog-title">
                                Rules
                            </Dialog.Title>
                            <Dialog.Description className="live-muted">
                                The same for both teams
                            </Dialog.Description>
                        </div>
                        <Dialog.Close asChild>
                            <button
                                type="button"
                                className="icon-button"
                                aria-label="Close rules"
                            >
                                <X aria-hidden size={20} />
                            </button>
                        </Dialog.Close>
                    </div>
                    <RulesPage board={board} />
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
