import type { ServiceQuery, ServiceReport } from "@/live/setup/service";
import type { ServiceReply } from "@/live/setup/service-worker";

const TIMEOUT_MS = 30_000;

/** Rejects with `signal.reason` when aborted, and with an `Error` otherwise. */
export async function requestService(
    query: ServiceQuery,
    signal: AbortSignal,
): Promise<ServiceReport> {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./service-worker.ts", import.meta.url), {
        type: "module",
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        return await new Promise<ServiceReport>((resolve, reject) => {
            const fail = (text: string) => reject(new Error(text));
            timeout = setTimeout(
                () => fail("The RTD timetable took too long"),
                TIMEOUT_MS,
            );
            signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
            });
            worker.onerror = worker.onmessageerror = () =>
                fail("Could not read the RTD timetable");
            worker.onmessage = ({ data }: MessageEvent<ServiceReply>) =>
                "error" in data ? fail(data.error) : resolve(data.report);
            worker.postMessage(query);
        });
    } finally {
        clearTimeout(timeout);
        worker.terminate();
    }
}
