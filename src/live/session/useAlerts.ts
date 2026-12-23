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

/** A change the player asked for that isn't saved on this phone yet. */
type Choice = { alerts: boolean };

function claim(
    choice: RefObject<Choice | null>,
    alerts: boolean,
): () => boolean {
    const mine = { alerts };
    choice.current = mine;
    return () => choice.current === mine;
}

export function useAlerts(
    api: GameApi,
    invite: Invite,
    serverKey: string | null,
    prefs: Prefs | null,
    savePrefs: (prefs: Prefs) => void,
    /** Reads what this phone has stored, even after the game closes. */
    savedPrefs?: () => Prefs | null,
): Alerts {
    const [state, setState] = useState<AlertState>("working");
    const synced = useRef(-Infinity);
    const choice = useRef<Choice | null>(null);
    const latest = useRef(prefs);
    latest.current = prefs;
    const stored = useCallback(
        () => (savedPrefs ? savedPrefs() : latest.current),
        [savedPrefs],
    );
    const deviceId = prefs?.deviceId;
    const wanted = prefs?.alerts === true;

    useEffect(
        () => () => {
            // Closing the game drops an unfinished opt-in, never an opt-out.
            if (choice.current?.alerts) choice.current = null;
        },
        [],
    );

    const save = useCallback(
        async (subscription: PushSubscriptionJSON, live: () => boolean) => {
            if (!deviceId) throw new Error("No device id");
            if (!live()) throw new Error("Alerts changed while subscribing");
            const result = await api.subscribe(invite, deviceId, subscription);
            if (!(choice.current ?? stored())?.alerts) {
                // An earlier unsubscribe may have reached the server before this save.
                await api.unsubscribe(invite, deviceId);
            }
            if (!result.ok) throw new Error("Subscription was not saved");
        },
        [api, invite, deviceId, stored],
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
        const live = claim(choice, true);
        setState("working");
        void enableNotifications(serverKey, (subscription) =>
            save(subscription, live),
        ).then((status) => {
            if (!live()) return;
            choice.current = null;
            if (status === "on") {
                synced.current = performance.now();
                savePrefs({ ...(stored() ?? prefs), alerts: true });
            }
            setState(status);
        });
    }, [serverKey, prefs, save, stored, savePrefs]);

    const turnOff = useCallback(() => {
        if (!prefs) return;
        const live = claim(choice, false);
        setState("working");
        void api.unsubscribe(invite, prefs.deviceId).then((result) => {
            if (!live()) return;
            choice.current = null;
            if (result.ok) {
                savePrefs({ ...(stored() ?? prefs), alerts: false });
            }
            setState(result.ok ? "off" : "error");
        });
    }, [api, invite, prefs, stored, savePrefs]);

    return { state: serverKey ? state : "no-key", turnOn, turnOff };
}
