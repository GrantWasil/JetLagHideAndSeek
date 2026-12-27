import { useCallback, useState } from "react";
import { z } from "zod";

const savedSchema = z.object({
    round: z.number().int(),
    seqs: z.array(z.number().int()),
});

const slot = (storageKey: string) => `denver-live:ignored:${storageKey}`;

function phoneStorage(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}

export function readIgnored(
    storage: Pick<Storage, "getItem"> | null,
    storageKey: string,
    round: number,
): ReadonlySet<number> {
    try {
        const saved = savedSchema.parse(
            JSON.parse(storage?.getItem(slot(storageKey)) ?? ""),
        );
        return new Set(saved.round === round ? saved.seqs : []);
    } catch {
        return new Set();
    }
}

export function writeIgnored(
    storage: Pick<Storage, "setItem"> | null,
    storageKey: string,
    round: number,
    seqs: ReadonlySet<number>,
): void {
    try {
        storage?.setItem(
            slot(storageKey),
            JSON.stringify({ round, seqs: [...seqs] }),
        );
    } catch {
        // The choice still holds until this page closes.
    }
}

/** Answers this phone leaves off its own map. They never go to the server or a teammate. */
export function useIgnored(storageKey: string | undefined, round: number) {
    const [ignored, setIgnored] = useState<ReadonlySet<number>>(() =>
        storageKey === undefined
            ? new Set()
            : readIgnored(phoneStorage(), storageKey, round),
    );
    const toggle = useCallback(
        (seq: number) => {
            const next = new Set(ignored);
            if (!next.delete(seq)) next.add(seq);
            setIgnored(next);
            if (storageKey !== undefined)
                writeIgnored(phoneStorage(), storageKey, round, next);
        },
        [ignored, storageKey, round],
    );
    return { ignored, toggle };
}
