import "./stop-card.css";

import type { StopState } from "@/live/inspection";
import type { Mode } from "@/live/transit";

/** The mark the map draws for a stop, next to its name or its count. */
export function StopGlyph({
    mode,
    state = "in",
}: {
    mode: Mode;
    state?: StopState;
}) {
    return (
        <svg
            className={`stop-glyph is-${state === "in" ? mode : state}`}
            viewBox="0 0 12 12"
            aria-hidden="true"
        >
            {state === "out" ? (
                <path d="M2.5 2.5l7 7m0-7l-7 7" />
            ) : mode === "rail" ? (
                <rect x="1.5" y="1.5" width="9" height="9" />
            ) : (
                <circle cx="6" cy="6" r="4.75" />
            )}
            {state === "excluded" ? <path d="M3.5 8.5l5-5" /> : null}
        </svg>
    );
}
