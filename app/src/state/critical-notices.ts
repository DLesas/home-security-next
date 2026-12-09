import type { NotificationObject } from "@hsn/protocol/app";

export const CRITICAL_NOTICE_AGE_MS = 24 * 60 * 60_000;
const MAX_CRITICAL_LINES = 3;

/** Selects the band’s visible groups, its full read scope, and when that selection next changes. */
export function selectCriticalNotices(notifications: readonly NotificationObject[], nowMs: number) {
  const recent: NotificationObject[] = [];
  let nextChangeAtMs = Infinity;
  for (const n of notifications) {
    if (!n.critical || n.read || n.atMs < nowMs - CRITICAL_NOTICE_AGE_MS) continue;
    if (n.atMs > nowMs) {
      nextChangeAtMs = Math.min(nextChangeAtMs, n.atMs);
      continue;
    }
    recent.push(n);
    // At exactly 24 hours the notice is still in the band.
    nextChangeAtMs = Math.min(nextChangeAtMs, n.atMs + CRITICAL_NOTICE_AGE_MS + 1);
  }
  recent.sort((a, b) => b.atMs - a.atMs || b.seq - a.seq);

  const groups = new Map<string, { newest: NotificationObject; count: number }>();
  for (const n of recent) {
    const key = `${n.category}:${n.device}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { newest: n, count: 1 });
    else group.count += 1;
  }
  return {
    lines: [...groups.values()].slice(0, MAX_CRITICAL_LINES),
    more: Math.max(0, groups.size - MAX_CRITICAL_LINES),
    recent,
    nextChangeAtMs,
  };
}
