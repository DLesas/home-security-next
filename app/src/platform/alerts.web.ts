/**
 * Alerting in a browser, the web build's side of `alerts.ts`: the browser's own notification if
 * the person allowed it, and no sound (the product owner's decision of 2026-12-07: the page's tone
 * was removed). A web page is no substitute for push: a closed tab is told nothing.
 */
import type { NoticePermission } from "./alerts-types";

export function noticePermission(): NoticePermission {
  return typeof Notification === "function" ? Notification.permission : "unsupported";
}

export function askNoticePermission(): Promise<NoticePermission> {
  return typeof Notification === "function"
    ? Notification.requestPermission()
    : Promise.resolve("unsupported");
}

export function showNotice(title: string, body: string, tag: string): void {
  if (typeof Notification !== "function" || Notification.permission !== "granted") return;
  try {
    new Notification(title, { body, tag });
  } catch {
    // A browser that refuses it: the banner remains.
  }
}

export function tone(): void {
  // A browser makes no sound: the banner, the browser's notice and the screen reader's
  // announcement remain.
}
