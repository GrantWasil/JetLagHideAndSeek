import { PenLine, Pentagon } from "lucide-react";
import type { ReactNode } from "react";

import { type Fit, STARTER_BOUNDARIES } from "@/live/board";
import type { EditorMode } from "@/live/setup/border";
import {
    type Draft,
    formatCount,
    sameRing,
    SIZE_LABEL,
} from "@/live/setup/draft";
import { SizeGuide } from "@/live/setup/GameTab";

export function BorderTab({
    draft,
    fit,
    edgeCount,
    onReviewEdge,
    onBorder,
    children,
}: {
    draft: Draft;
    fit: Fit | null;
    edgeCount: number;
    onReviewEdge: () => void;
    onBorder: (mode: EditorMode) => void;
    children: ReactNode;
}) {
    const isCustomBorder = !sameRing(
        draft.border.ring,
        STARTER_BOUNDARIES[draft.size],
    );
    const sizeLabel = SIZE_LABEL[draft.size];
    return (
        <div className="game-tab">
            <div className="field">
                <div className="button-row">
                    <button
                        type="button"
                        className="secondary"
                        id="setup-edit"
                        onClick={() => onBorder("edit")}
                    >
                        <PenLine aria-hidden size={18} />
                        Edit border
                    </button>
                    <button
                        type="button"
                        className="secondary tinted"
                        id="setup-draw"
                        onClick={() => onBorder("draw")}
                    >
                        <Pentagon aria-hidden size={18} />
                        Draw border
                    </button>
                </div>
                <p className="help num">
                    {draft.border.corners.length} points ·{" "}
                    {isCustomBorder ? "Custom" : `${sizeLabel} preset`}
                </p>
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

            {children}

            <SizeGuide size={draft.size} fit={fit} />
        </div>
    );
}
