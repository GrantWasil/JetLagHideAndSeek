const FALLBACK_TITLE = "Game update";
const MAX_TITLE_LENGTH = 64;
const DEVICE_ID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REFRESH = { type: "live-refresh" };

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

function parseTitle(value) {
    return typeof value === "string" &&
        value.length > 0 &&
        value.length <= MAX_TITLE_LENGTH
        ? value
        : FALLBACK_TITLE;
}

function parseDeviceId(value) {
    return typeof value === "string" && DEVICE_ID.test(value)
        ? value
        : undefined;
}

function parseNotice(data) {
    try {
        const { title, deviceId } = data.json();
        return { title: parseTitle(title), deviceId: parseDeviceId(deviceId) };
    } catch {
        return { title: FALLBACK_TITLE };
    }
}

function windowClients() {
    return self.clients.matchAll({ type: "window", includeUncontrolled: true });
}

async function signalRefresh() {
    for (const client of await windowClients()) {
        client.postMessage(REFRESH);
    }
}

async function focusRoot() {
    const clients = await windowClients();
    const root = clients.find((client) => new URL(client.url).pathname === "/");
    if (!root) {
        await self.clients.openWindow("/");
        return;
    }
    root.postMessage(REFRESH);
    await root.focus();
}

self.addEventListener("push", (event) => {
    const { title, deviceId } = parseNotice(event.data);
    event.waitUntil(
        Promise.all([
            self.registration.showNotification(title, {
                tag: deviceId ?? "live-round",
                data: deviceId,
                renotify: true,
                icon: "/live/icon-192.png",
            }),
            signalRefresh(),
        ]),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const deviceId = parseDeviceId(event.notification.data);
    event.waitUntil(
        deviceId
            ? self.clients.openWindow(`/#notice=${deviceId}`)
            : focusRoot(),
    );
});
