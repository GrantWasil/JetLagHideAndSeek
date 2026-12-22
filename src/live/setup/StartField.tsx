import { StartStar } from "@/live/StartStar";
import type { TransitStop } from "@/live/transit";

export function StartField({
    stop,
    detail,
    problem,
    onFind,
    onShow,
    onClear,
}: {
    stop?: TransitStop;
    detail?: string;
    problem?: string;
    onFind: () => void;
    onShow: () => void;
    onClear: () => void;
}) {
    return (
        <section className="field" aria-labelledby="start-title">
            <h2 id="start-title" className="field-title">
                Start
            </h2>
            {stop ? (
                <>
                    <div className="start-row">
                        <StartStar />
                        <p>
                            <strong>{stop.name}</strong>
                            {problem ? null : (
                                <span className="muted">{detail}</span>
                            )}
                        </p>
                    </div>
                    <p
                        className={problem ? "error" : "help"}
                        id="setup-start-help"
                    >
                        {problem ??
                            "Both teams will see this star. To change it, tap another stop, then Use as start."}
                    </p>
                    <div className="button-row">
                        <button
                            type="button"
                            className="secondary"
                            id="setup-start"
                            aria-describedby={
                                problem ? "setup-start-help" : undefined
                            }
                            onClick={problem ? onFind : onShow}
                        >
                            {problem ? "Choose another" : "Show on map"}
                            <span className="sr-only"> start</span>
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            onClick={onClear}
                        >
                            Clear<span className="sr-only"> start</span>
                        </button>
                    </div>
                </>
            ) : (
                <>
                    <p className="help">
                        Optional. Tap a stop on the map, then Use as start. Both
                        teams will see it as a star.
                    </p>
                    <div className="button-row">
                        <button
                            type="button"
                            className="secondary"
                            id="setup-start"
                            onClick={onFind}
                        >
                            Find a stop
                        </button>
                    </div>
                </>
            )}
        </section>
    );
}
