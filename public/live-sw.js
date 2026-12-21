const FALLBACK_TITLE = "Game update";
const MAX_TITLE_LENGTH = 64;
const REFRESH = { type: "live-refresh" };

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

function noticeTitle(data) {
    try {
        const { title } = data.json();
        return typeof title === "string" &&
            title.length > 0 &&
            title.length <= MAX_TITLE_LENGTH
            ? title
            : FALLBACK_TITLE;
    } catch {
        return FALLBACK_TITLE;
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
    event.waitUntil(
        Promise.all([
            self.registration.showNotification(noticeTitle(event.data), {
                tag: "live-round",
                renotify: true,
                icon: "/android-chrome-192x192.png",
            }),
            signalRefresh(),
        ]),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(focusRoot());
});
