/** Missed openings on the notification list use the decision the hub lets this viewer read. */
import { testRouter } from "./support/render";
import { expect, test } from "bun:test";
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
