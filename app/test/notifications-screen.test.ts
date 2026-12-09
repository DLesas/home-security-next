/** The critical band and the notifications list, including authorized missed-opening details. */
import { testRouter } from "./support/render";
import { expect, spyOn, test } from "bun:test";
import {
  type AppOpBody,
  type AppOpName,
  type HistoryRow,
  type NotificationObject,
} from "@hsn/protocol/app";
import { toHex } from "@hsn/protocol/messages";
import { eventAtDetail } from "@hsn/protocol/records";
import { createElement, Fragment } from "react";
import type { RequestOutcome } from "../src/hub/channel";
import { clientScreen, screenAct } from "./support/client-screen";
import { screenWorld, textOf } from "./support/screens";

const { CriticalNotices, NotificationsScreen } = await import("../src/ui/notifications");
const START = Date.UTC(2026, 11, 4, 9, 10);
const END = Date.UTC(2026, 11, 4, 9, 13);
const MISSED = {
  seq: 41,
  cause: 37,
  kind: "door_changes_missed",
  category: "stateUnexpected",
  critical: true,
  device: 4,
  atMs: END + 60_000,
  clockOk: true,
  delayed: false,
  read: false,
} as const satisfies NotificationObject;

test.each([false, true])("pressing a notification opens its page (band: %j)", async (band) => {
  const notification = {
    ...MISSED,
    atMs: Date.now(),
    kind: "hub_network_changed",
    category: "hub",
    device: null,
  } as const;
  const world = await screenWorld({ notifications: [notification] });
  const reads: unknown[] = [];
  const client = {
    ...world.client,
    /** Serves the notification list and records single-row reads. */
    request<N extends AppOpName>(op: N, body: AppOpBody<N>): Promise<RequestOutcome<N>> {
      if (op === "notifications.list")
        return Promise.resolve({
          ok: true,
          repeat: false,
          body: { notifications: [notification] },
        } as RequestOutcome<N>);
      if (op === "notifications.read") {
        reads.push(body);
        return Promise.resolve({ ok: true, repeat: false, body: {} } as RequestOutcome<N>);
      }
      return Promise.resolve({ ok: false, local: "offline" });
    },
  };
  const screen = clientScreen();
  testRouter.push.mockClear();
  try {
    await screen.render(
      world.wrap(createElement(band ? CriticalNotices : NotificationsScreen), client),
    );
    await screenAct(() => Bun.sleep(5));
    if (band) {
      const label = /aria-label="([^"]* — Open This home)"/u.exec(screen.html())?.[1] ?? "";
      expect(label).toContain("The hub");
      expect(await screen.press(label, "link")).toBe(true);
    } else {
      // A row shows several lines, so its link is named by them and takes no separate label.
      expect(screen.html()).not.toContain("— Open");
      expect(await screen.pressLink("/site")).toBe(true);
    }
    expect(testRouter.push).toHaveBeenCalledTimes(1);
    expect(testRouter.push).toHaveBeenLastCalledWith("/site");
    expect(reads).toEqual(band ? [] : [{ seqs: [notification.seq] }]);
    if (!band) {
      expect(textOf(screen.html())).not.toContain("Mark as read");
      expect(client.live.getState().notifications[0]?.read).toBe(true);
    }
  } finally {
    await screenAct(() => Bun.sleep(5));
    await screen.close();
  }
});

test("the critical band links the newest in each group and marks all recent groups read", async () => {
  const now = Date.now();
  const base = { ...MISSED, atMs: now - 1_000, device: null };
  const notifications = [
    { ...base, seq: 41, kind: "restored", category: "hub" },
    { ...base, seq: 47, kind: "hub_network_changed", category: "hub", atMs: now - 1 },
    { ...base, seq: 46, kind: "alarm", category: "alarm", atMs: now - 2 },
    { ...base, seq: 45, kind: "countdown_started", category: "countdown", atMs: now - 3 },
    { ...base, seq: 44, kind: "tamper_opened", category: "tamper", atMs: now - 4 },
    { ...base, seq: 43, kind: "jamming_started", category: "jamming", atMs: now - 5 },
    { ...base, seq: 42, kind: "tamper_opened", category: "tamper" },
    { ...base, seq: 40, kind: "alarm", category: "alarm", atMs: now - 25 * 60 * 60_000 },
  ] satisfies readonly NotificationObject[];
  const world = await screenWorld({ notifications });
  const reads: unknown[] = [];
  const client = {
    ...world.client,
    /** Records the band’s read request and accepts it. */
    request<N extends AppOpName>(op: N, body: AppOpBody<N>): Promise<RequestOutcome<N>> {
      if (op !== "notifications.read") return Promise.resolve({ ok: false, local: "offline" });
      reads.push(body);
      return Promise.resolve({ ok: true, repeat: false, body: {} } as RequestOutcome<N>);
    },
  };
  const screen = clientScreen();
  testRouter.push.mockClear();
  try {
    await screen.render(world.wrap(createElement(CriticalNotices), client));
    expect(textOf(screen.html())).toContain("The hub itself (2 times) Alarm Countdown and 2 more");
    expect(await screen.press("The hub itself (2 times) — Open This home", "link")).toBe(true);
    expect(await screen.pressLink("/notifications")).toBe(true);
    expect(testRouter.push.mock.calls).toEqual([["/site"], ["/notifications"]]);
    expect(reads).toEqual([]);
    expect(await screen.press("Mark as read")).toBe(true);
    expect(reads).toEqual([{ seqs: [47, 46, 45, 44, 43, 42, 41] }]);
    expect(textOf(screen.html())).not.toContain("Needs attention now");
    expect(
      client.live
        .getState()
        .notifications.filter((n) => !n.read)
        .map((n) => n.seq),
    ).toEqual([40]);
  } finally {
    await screen.close();
  }
});

test("the mounted critical band expires without marking the notice read", async () => {
  const now = Date.now();
  const remainingMs = 60_000;
  const notifications = [{ ...MISSED, atMs: now - 86_400_000 + remainingMs }];
  const world = await screenWorld({ notifications });
  const screen = clientScreen();
  const clock = spyOn(Date, "now").mockReturnValue(now);
  const timers = spyOn(globalThis, "setTimeout");
  try {
    await screen.render(world.wrap(createElement(CriticalNotices)));
    expect(textOf(screen.html())).toContain("Needs attention now");
    const expiry = timers.mock.calls.find(([, delay]) => delay === remainingMs + 1)?.[0];
    expect(expiry).toBeDefined();
    clock.mockReturnValue(now + remainingMs + 1);
    await screenAct(() => {
      expiry?.();
    });
    expect(textOf(screen.html())).not.toContain("Needs attention now");
    expect(world.client.live.getState().notifications).toEqual(notifications);
  } finally {
    await screen.close();
    timers.mockRestore();
    clock.mockRestore();
  }
});

/** Builds the exact history record returned by the hub, including two little-endian times. */
function decision(start: number, end: number, seq: number = MISSED.cause): HistoryRow {
  return {
    kind: "decision",
    row: {
      kind: "decision",
      row: {
        seq,
        atMs: MISSED.atMs,
        clockOk: true,
        kind: MISSED.kind,
        deviceId: MISSED.device,
        causeSeq: 35,
        value: 2,
        detail: toHex(eventAtDetail(start)) + toHex(eventAtDetail(end)),
      },
    },
  };
}

const forbidden = {
  ok: false,
  error: { code: "unauthorized", detail: {} },
} as const satisfies RequestOutcome<"history.query">;

/** Supplies a successful history page in the on-wire row shape. */
function page(row: HistoryRow): RequestOutcome<"history.query"> {
  return { ok: true, body: { rows: [row] }, repeat: false };
}

test.each([
  ["a known window", page(decision(START, END)), true],
  ["no history access", forbidden, false],
  ["a zero bound", page(decision(0, END)), false],
  ["reversed bounds", page(decision(END, START)), false],
  ["equal bounds", page(decision(START, START)), false],
  ["an earlier decision", page(decision(START, END, MISSED.cause - 1)), false],
] as const)("a missed opening with %s", async (_case, history, known) => {
  const world = await screenWorld({
    session: { boot: 1, client: 7, person: 2, kind: "web", hub: "fixture" },
    hub: {
      hub: "1.0.0",
      proto: 1,
      identity: "fixture",
      fingerprint: "fixture",
      timeZone: "Europe/London",
      clockTrusted: true,
      boot: 1,
    },
    devices: {
      4: {
        id: 4,
        name: "Front door",
        role: "sensor",
        state: "contacted",
        firmware: "1.0.0",
        batteryPercent: null,
        signal: null,
        temperatureC: null,
        lastSeenMs: null,
        heardBy: null,
        health: { silent: false, batteryLow: false, tamperOpen: false, poorLink: false },
      },
    },
  });
  const lookups: unknown[] = [];
  let historyReply = history;
  const client = {
    ...world.client,
    /** Serves the notification list and records each attempt to read the decision. */
    request<N extends AppOpName>(op: N, body: AppOpBody<N>): Promise<RequestOutcome<N>> {
      if (op === "history.query") {
        lookups.push(body);
        return Promise.resolve(historyReply as RequestOutcome<N>);
      }
      if (op === "notifications.list")
        return Promise.resolve({
          ok: true,
          repeat: false,
          body: {
            notifications: [
              MISSED,
              { ...MISSED, seq: 42, cause: 38, kind: "door_state_unexpected" },
            ],
          },
        } as RequestOutcome<N>);
      return Promise.resolve({ ok: false, local: "offline" });
    },
  };
  const screen = clientScreen();
  const list = world.wrap(createElement(NotificationsScreen), client);
  try {
    await screen.render(list);
    await screenAct(() => Bun.sleep(5));
    await screenAct(() => Bun.sleep(5));
    expect(textOf(screen.html())).toContain(
      "Front door was opened while armed, and the hub did not get the report. " +
        (known
          ? "It happened between Dec 4, 2026 at 9:10 AM and Dec 4, 2026 at 9:13 AM."
          : "It happened at or before Dec 4, 2026 at 9:14 AM."),
    );
    expect(textOf(screen.html())).toContain("A door or cover not as expected: Front door");
    // Only the missed opening triggers a lookup, with the exact decision at the top of the page.
    const request = { devices: [4], kinds: ["decision"], before: 38, limit: 1 };
    expect(lookups).toEqual([request]);
    if (known) {
      await screen.render(world.wrap(createElement(Fragment), client));
      await screen.render(list);
      await screenAct(() => Bun.sleep(5));
      expect(textOf(screen.html())).toContain("It happened between");
      expect(lookups).toEqual([request]);

      // A permissions change must stop showing the earlier, authorized history.
      historyReply = forbidden;
      await screenAct(() => {
        client.live.setState((state) => ({
          stale: { ...state.stale, people: state.stale.people + 1 },
        }));
      });
      await screenAct(() => Bun.sleep(5));
      expect(textOf(screen.html())).toContain("It happened at or before");
      expect(textOf(screen.html())).not.toContain("It happened between");
      expect(lookups).toEqual([request, request]);
    }
  } finally {
    await screenAct(() => Bun.sleep(5));
    await screen.close();
  }
});
