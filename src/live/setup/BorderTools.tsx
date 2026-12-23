import { Circle, Hand, Layers, Pencil, Pentagon } from "lucide-react";
import type { ReactNode } from "react";

import type { Size } from "@/live/board";
import type { DrawTool, Editor } from "@/live/setup/border";
import { formatArea, formatCount, SIZE_LABEL } from "@/live/setup/draft";

const TOOLS = [
    { id: "freehand", label: "Freehand", Icon: Pencil },
    { id: "radius", label: "Radius", Icon: Circle },
    { id: "points", label: "Points", Icon: Pentagon },
    { id: "move", label: "Pan", Icon: Hand },
] as const;

function areaGap(target: number, area: number | null) {
    if (area === null) return `Up to ${formatCount(target)} sq mi`;
    const gap = target - area;
    if (gap >= 0 && gap < 0.05) return "At target";
    const amount = Math.abs(gap) < 0.05 ? "<0.1" : formatArea(Math.abs(gap));
    return `${amount} sq mi ${gap < 0 ? "over" : "left"}`;
}

export function BorderTools({
    editor,
    size,
    target,
    area,
    summary,
    onTool,
    onFit,
    loading,
    heat,
    onHeat,
}: {
    editor: Editor;
    size: Size;
    target: number;
    area: number | null;
    summary: ReactNode;
    onTool: (tool: DrawTool) => void;
    onFit: () => void;
    loading: boolean;
    heat: boolean;
    onHeat: () => void;
}) {
    return (
        <header className="setup-top border-tools">
            {editor.corners.length === 0 ? (
                <>
                    <h1 className="sr-only">Draw a border · {summary}</h1>
                    <fieldset className="border-tools__modes">
                        <legend className="sr-only">Drawing tool</legend>
                        {TOOLS.map(({ id, label, Icon }) => (
                            <label key={id}>
                                <input
                                    type="radio"
                                    name="draw-tool"
                                    className="sr-only"
                                    checked={editor.tool === id}
                                    onChange={() => onTool(id)}
                                />
                                <span>
                                    <Icon size={17} aria-hidden />
                                    {label}
                                </span>
                            </label>
                        ))}
                    </fieldset>
                </>
            ) : (
                <>
                    <div className="border-tools__size num">
                        <h1>
                            <span>{SIZE_LABEL[size]} · </span>
                            {areaGap(target, area)}
                        </h1>
                        <p>{summary}</p>
                    </div>
                    {area !== null && (
                        <button
                            type="button"
                            className="secondary num"
                            onClick={onFit}
                            disabled={loading || editor.dragFrom !== null}
                        >
                            Fit to {formatCount(target)}
                            <span className="sr-only"> sq mi</span>
                        </button>
                    )}
                </>
            )}
            <button
                type="button"
                aria-pressed={heat}
                className="secondary border-tools__heat"
                onClick={onHeat}
            >
                <Layers aria-hidden size={17} /> Heatmap
            </button>
        </header>
    );
}
