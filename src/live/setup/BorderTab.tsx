import { PenLine, Pentagon } from "lucide-react";

import { type Fit, STARTER_BOUNDARIES } from "@/live/board";
import { borderPointCount, type EditorMode } from "@/live/setup/border";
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
}: {
    draft: Draft;
    fit: Fit | null;
    edgeCount: number;
    onReviewEdge: () => void;
    onBorder: (mode: EditorMode) => void;
}) {
    const isCustomBorder = !sameRing(
        draft.boundary,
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
                        className="secondary"
                        id="setup-draw"
                        onClick={() => onBorder("draw")}
                    >
                        <Pentagon aria-hidden size={18} />
                        Draw border
                    </button>
                </div>
                <p className="help num">
                    {borderPointCount(draft.boundary)} points ·{" "}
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

            <SizeGuide size={draft.size} fit={fit} />
        </div>
    );
}
