import {
    type RefObject,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";

import type { Invite } from "@/live/api";
import type { GameApi } from "@/live/client";
import {
    enableNotifications,
    type NotificationStatus,
    notificationStatus,
    notificationSupport,
} from "@/live/notifications";

import type { Prefs } from "./store";

export type AlertState = NotificationStatus | "no-key" | "working";

const RESYNC_MS = 60_000;

export interface Alerts {
    state: AlertState;
    turnOn(): void;
    turnOff(): void;
}

function claim(choice: RefObject<object | null>): () => boolean {
    const mine = {};
    choice.current = mine;
    return () => choice.current === mine;
}

export function useAlerts(
    api: GameApi,
    invite: Invite,
    serverKey: string | null,
    prefs: Prefs | null,
    savePrefs: (prefs: Prefs) => void,
): Alerts {
    const [state, setState] = useState<AlertState>("working");
    const synced = useRef(-Infinity);
    const choice = useRef<object | null>(null);
    const left = useRef(false);
    const latest = useRef(prefs);
    latest.current = prefs;
    const deviceId = prefs?.deviceId;
    const wanted = prefs?.alerts === true;

    useEffect(() => {
        left.current = false;
        return () => {
            left.current = true;
            choice.current = null;
        };
    }, []);

    const save = useCallback(
        async (subscription: PushSubscriptionJSON, live: () => boolean) => {
            if (!deviceId) throw new Error("No device id");
            if (!live()) throw new Error("Alerts changed while subscribing");
            const result = await api.subscribe(invite, deviceId, subscription);
            if (left.current) {
                // An earlier unsubscribe may have reached the server before this save.
                await api.unsubscribe(invite, deviceId);
            }
            if (!result.ok) throw new Error("Subscription was not saved");
        },
        [api, invite, deviceId],
    );

    useEffect(() => {
        if (!serverKey) return;
        let current = true;
        const live = () => current && !choice.current;
        const settle = (status: NotificationStatus) => {
            if (live()) setState(status === "on" && !wanted ? "off" : status);
        };
        const resync = () => {
            const due = performance.now() - synced.current > RESYNC_MS;
            if (
                wanted &&
                due &&
                notificationSupport() === "supported" &&
                Notification.permission === "granted"
            ) {
                synced.current = performance.now();
                setState("working");
                void enableNotifications(serverKey, (subscription) =>
                    save(subscription, live),
                ).then(settle);
            } else {
                void notificationStatus().then(settle);
            }
        };
        resync();
        const onVisible = () => {
            if (document.visibilityState === "visible") resync();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            current = false;
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [serverKey, wanted, save]);

    const turnOn = useCallback(() => {
        if (!serverKey || !prefs) return;
        const live = claim(choice);
        setState("working");
        void enableNotifications(serverKey, (subscription) =>
            save(subscription, live),
        ).then((status) => {
            if (!live()) return;
            choice.current = null;
            if (status === "on") {
                synced.current = performance.now();
                savePrefs({ ...(latest.current ?? prefs), alerts: true });
            }
            setState(status);
        });
    }, [serverKey, prefs, save, savePrefs]);

    const turnOff = useCallback(() => {
        if (!prefs) return;
        const live = claim(choice);
        setState("working");
        void api.unsubscribe(invite, prefs.deviceId).then((result) => {
            if (!live()) return;
            choice.current = null;
            if (result.ok) {
                savePrefs({ ...(latest.current ?? prefs), alerts: false });
            }
            setState(result.ok ? "off" : "error");
        });
    }, [api, invite, prefs, savePrefs]);

    return { state: serverKey ? state : "no-key", turnOn, turnOff };
}
