import { LoaderCircle } from "lucide-react";
import {
    type ReactNode,
    useEffect,
    useMemo,
    useReducer,
    useState,
} from "react";

type Result<T> = { status: "ready"; value: T } | { status: "failed" };
export type Load<T> = { retry: () => void } & (
    | { status: "loading" }
    | Result<T>
);

/** Aborts `load` when it changes, and never returns an earlier one's result. */
export function useLoad<T>(
    load: ((signal: AbortSignal) => Promise<T>) | null,
): Load<T> {
    const [attempt, retry] = useReducer((n: number) => n + 1, 0);
    const job = useMemo(() => ({ load, attempt }), [load, attempt]);
    const [done, setDone] = useState<{ job: object; result: Result<T> }>();
    useEffect(() => {
        if (!job.load) return;
        const controller = new AbortController();
        const finish = (result: Result<T>) => {
            if (!controller.signal.aborted) setDone({ job, result });
        };
        job.load(controller.signal).then(
            (value) => finish({ status: "ready", value }),
            () => finish({ status: "failed" }),
        );
        return () => controller.abort();
    }, [job]);
    return done?.job === job
        ? { ...done.result, retry }
        : { status: "loading", retry };
}

export function Waiting({ children }: { children: ReactNode }) {
    return (
        <p className="service-wait" role="status">
            <LoaderCircle aria-hidden size={18} className="spin" />
            {children}
        </p>
    );
}

export function Problem({
    children,
    onRetry,
}: {
    children: ReactNode;
    onRetry: () => void;
}) {
    return (
        <div className="notice" role="alert">
            <p>{children}</p>
            <button
                type="button"
                className="secondary compact"
                onClick={onRetry}
            >
                Try again
            </button>
        </div>
    );
}
