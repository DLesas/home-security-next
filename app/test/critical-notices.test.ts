import { expect, test } from "bun:test";
import type { NotificationObject } from "@hsn/protocol/app";
import { selectCriticalNotices } from "../src/state/critical-notices";

const NOW = Date.UTC(2026, 11, 9, 12);
const DAY = 86_400_000;

/** Builds a recent unread critical notice unless the test supplies another field. */
function notice(seq: number, overrides: Partial<NotificationObject> = {}): NotificationObject {
  return {
    seq,
    atMs: NOW - 2_000,
    clockOk: true,
    kind: "alarm",
    category: "alarm",
    critical: true,
    device: 4,
    cause: null,
    read: false,
    delayed: false,
    ...overrides,
  };
}

test("the band includes only unread critical notices in the last 24 hours", () => {
  const exact = notice(2, { atMs: NOW - DAY });
  const band = selectCriticalNotices(
    [
      notice(1, { atMs: NOW - DAY - 1 }),
      exact,
      notice(3, { atMs: NOW + 1 }),
      notice(4, { read: true }),
      notice(5, { critical: false }),
    ],
    NOW,
  );
  expect(band.lines).toEqual([{ newest: exact, count: 1 }]);
  expect(band.nextChangeAtMs).toBe(NOW + 1);
});

test("groups by both category and device and keeps each group's newest notice", () => {
  const newest = notice(2, { atMs: NOW });
  const otherDevice = notice(3, { device: 5 });
  const otherCategory = notice(4, { category: "countdown", atMs: NOW - 3_000 });
  const earlier = notice(8);
  const sameTime = notice(1, { atMs: NOW });
  const band = selectCriticalNotices([earlier, otherDevice, sameTime, otherCategory, newest], NOW);
  expect(band.lines).toEqual([
    { newest, count: 3 },
    { newest: otherDevice, count: 1 },
    { newest: otherCategory, count: 1 },
  ]);
  expect(band.more).toBe(0);
});

const many = [
  notice(1, { device: 1 }),
  notice(6, { device: 5, atMs: NOW - 6_000 }),
  notice(3, { device: 3, atMs: NOW - 1_000 }),
  notice(2, { device: 2, atMs: NOW }),
  notice(4, { device: 4 }),
  notice(5, { device: 4, atMs: NOW - 4_000 }),
  notice(7, { device: 2, atMs: NOW - 5_000 }),
];

test("shows the three newest groups and counts the remaining groups", () => {
  const band = selectCriticalNotices(many, NOW);
  expect(band.lines.map(({ newest }) => newest.seq)).toEqual([2, 3, 4]);
  expect(band.more).toBe(2);
});

test("the read scope covers folded and hidden notices and leaves older ones unread", () => {
  const old = notice(8, { atMs: NOW - DAY - 1 });
  const nonCritical = notice(9, { critical: false });
  const read = notice(10, { read: true });
  const { recent } = selectCriticalNotices([...many, old, nonCritical, read], NOW);
  expect(recent.map(({ seq }) => seq)).toEqual([2, 3, 4, 1, 5, 7, 6]);
});
