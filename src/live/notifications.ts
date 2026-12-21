export type NotificationSupport = "supported" | "unsupported" | "needs-install";

export type NotificationStatus =
    | Exclude<NotificationSupport, "supported">
    | "denied"
    | "off"
    | "on"
    | "error";

export type SubscriptionCallback = (
    subscription: PushSubscriptionJSON,
) => Promise<void>;

export const LIVE_SERVICE_WORKER = "/live-sw.js";
export const LIVE_REFRESH_MESSAGE = "live-refresh";

function isAppleMobile(): boolean {
    const { userAgent, maxTouchPoints } = navigator;
    return (
        /iPhone|iPad|iPod/.test(userAgent) ||
        (userAgent.includes("Macintosh") && maxTouchPoints > 1)
    );
}

function isStandalone(): boolean {
    return (
        ("standalone" in navigator && navigator.standalone === true) ||
        window.matchMedia("(display-mode: standalone)").matches
    );
}

export function notificationSupport(): NotificationSupport {
    if (typeof navigator === "undefined") return "unsupported";
    if (isAppleMobile() && !isStandalone()) return "needs-install";
    if (
        "serviceWorker" in navigator &&
        typeof PushManager !== "undefined" &&
        typeof Notification !== "undefined"
    ) {
        return "supported";
    }
    return "unsupported";
}

export async function registerLiveServiceWorker(): Promise<ServiceWorkerRegistration | null> {
    if (
        import.meta.env.BASE_URL !== "/" ||
        notificationSupport() !== "supported"
    ) {
        return null;
    }
    try {
        await navigator.serviceWorker.register(LIVE_SERVICE_WORKER, {
            scope: "/",
        });
        return await navigator.serviceWorker.ready;
    } catch {
        return null;
    }
}

async function currentSubscription(): Promise<PushSubscription | null> {
    const registration = await navigator.serviceWorker.getRegistration("/");
    return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function notificationStatus(): Promise<NotificationStatus> {
    const support = notificationSupport();
    if (support !== "supported") return support;
    if (Notification.permission === "denied") return "denied";
    if (Notification.permission !== "granted") return "off";
    try {
        return (await currentSubscription()) ? "on" : "off";
    } catch {
        return "error";
    }
}

function decodeKey(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameKey(current: ArrayBuffer | null, wanted: Uint8Array): boolean {
    if (!current || current.byteLength !== wanted.length) return false;
    return new Uint8Array(current).every((byte, i) => byte === wanted[i]);
}

export async function enableNotifications(
    applicationServerKey: string,
    saveSubscription: SubscriptionCallback,
): Promise<NotificationStatus> {
    const support = notificationSupport();
    if (support !== "supported") return support;
    try {
        const permission =
            Notification.permission === "default"
                ? await Notification.requestPermission()
                : Notification.permission;
        if (permission === "denied") return "denied";
        if (permission !== "granted") return "off";
        const registration = await registerLiveServiceWorker();
        if (!registration) return "error";
        const key = decodeKey(applicationServerKey);
        let subscription = await registration.pushManager.getSubscription();
        if (
            subscription &&
            !sameKey(subscription.options.applicationServerKey, key)
        ) {
            await subscription.unsubscribe();
            subscription = null;
        }
        subscription ??= await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
        });
        await saveSubscription(subscription.toJSON());
        return "on";
    } catch {
        return "error";
    }
}

export async function disableNotifications(
    deleteSubscription: SubscriptionCallback,
): Promise<NotificationStatus> {
    const support = notificationSupport();
    if (support !== "supported") return support;
    try {
        const subscription = await currentSubscription();
        if (!subscription) return "off";
        await deleteSubscription(subscription.toJSON());
        await subscription.unsubscribe();
        return "off";
    } catch {
        return "error";
    }
}

export function onLiveRefresh(listener: () => void): () => void {
    if (notificationSupport() !== "supported") return () => undefined;
    const container = navigator.serviceWorker;
    const handle = (event: MessageEvent<unknown>) => {
        const { data } = event;
        if (
            typeof data === "object" &&
            data !== null &&
            "type" in data &&
            data.type === LIVE_REFRESH_MESSAGE
        ) {
            listener();
        }
    };
    container.addEventListener("message", handle);
    container.startMessages();
    return () => container.removeEventListener("message", handle);
}
