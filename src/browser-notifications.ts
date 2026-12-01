import type { DmEvent } from "../shared/dm";
import { t } from "./i18n";

type Preferences = { enabled: boolean; previews: boolean };
const defaults: Preferences = { enabled: false, previews: false };
const key = (userId: number) => `sonosphere:browser-notifications:${userId}`;

export function browserNotificationPreferences(userId: number): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key(userId)) ?? "null");
    return { enabled: saved?.enabled === true, previews: saved?.previews === true };
  } catch {
    return defaults;
  }
}

export function saveBrowserNotificationPreferences(userId: number, preferences: Preferences) {
  localStorage.setItem(key(userId), JSON.stringify(preferences));
}

export function browserNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof Notification === "undefined" || !globalThis.isSecureContext || !navigator.serviceWorker) {
    return "unsupported";
  }
  return Notification.permission;
}

export async function showDmBrowserNotification(userId: number, event: DmEvent) {
  if (event.t !== "dm" && event.t !== "dm-group") return;
  if (event.message.from === userId || event.message.deleted) return;
  if (event.t === "dm-group" && (event.message.event || !event.toast || !event.unread)) return;
  if (event.t === "dm" && !event.thread.unread && event.thread.status !== "request") return;
  if ("muted" in event && event.muted === true) return;
  if (event.t === "dm" && "muted" in event.thread && event.thread.muted === true) return;

  if (document.visibilityState !== "hidden" || browserNotificationPermission() !== "granted") return;
  if (!browserNotificationPreferences(userId).enabled) return;

  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active) return;
  const url = event.t === "dm" ? `/messages/${event.thread.id}` : `/messages/g/${event.groupId}`;
  const tag = `sonosphere-dm:${userId}:${url}:${event.message.id}`;
  const show = async () => {
    if ((await registration.getNotifications({ tag })).length) return;
    const preferences = browserNotificationPreferences(userId);
    if (!preferences.enabled || document.visibilityState !== "hidden" || Notification.permission !== "granted") return;
    const body = preferences.previews ? event.message.body.trim().slice(0, 160) : "";
    await registration.showNotification(t("messages.browserNotificationTitle"), {
      body: body || t("messages.browserNotificationBody"),
      tag,
      data: { dmUrl: url },
    });
  };
  if (navigator.locks) await navigator.locks.request(tag, show);
  else await show();
}
