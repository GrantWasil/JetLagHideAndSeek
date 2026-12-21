import { useCallback, useEffect, useRef, useState } from "react";

import type { Invite } from "@/live/api";
import type { GameApi } from "@/live/client";
import {
    enableNotifications,
    type NotificationStatus,
    notificationStatus,
    notificationSupport,
    type SubscriptionCallback,
} from "@/live/notifications";

import type { Prefs } from "./store";

export type AlertState = NotificationStatus | "no-key" | "working";

const RESYNC_MS = 60_000;

export interface Alerts {
    state: AlertState;
    turnOn(): void;
    turnOff(): void;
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
    const deviceId = prefs?.deviceId;
    const wanted = prefs?.alerts === true;

    const save = useCallback<SubscriptionCallback>(
        async (subscription) => {
            if (!deviceId) throw new Error("No device id");
            const result = await api.subscribe(invite, deviceId, subscription);
            if (!result.ok) throw new Error("Subscription was not saved");
        },
        [api, invite, deviceId],
    );

    useEffect(() => {
        if (!serverKey) {
            setState("no-key");
            return;
        }
        let current = true;
        const settle = (status: NotificationStatus) => {
            if (current) setState(status === "on" && !wanted ? "off" : status);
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
                void enableNotifications(serverKey, save).then(settle);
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
        setState("working");
        void enableNotifications(serverKey, save).then((status) => {
            if (status === "on") {
                synced.current = performance.now();
                savePrefs({ ...prefs, alerts: true });
            }
            setState(status);
        });
    }, [serverKey, prefs, save, savePrefs]);

    const turnOff = useCallback(() => {
        if (!prefs) return;
        setState("working");
        void api.unsubscribe(invite, prefs.deviceId).then((result) => {
            if (result.ok) savePrefs({ ...prefs, alerts: false });
            setState(result.ok ? "off" : "error");
        });
    }, [api, invite, prefs, savePrefs]);

    return { state, turnOn, turnOff };
}
