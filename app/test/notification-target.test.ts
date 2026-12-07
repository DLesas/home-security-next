/** Checks precedence and both device and no-device destinations. */
import { expect, test } from "bun:test";
import type { NotificationCategory } from "@hsn/protocol/app";
import { notificationTarget } from "../src/ui/notification-target";

const cases = [
  ["wifi_not_joined", "alarm", 7, "/site"],
  ["hub_network_changed", "hub", null, "/site"],
  ["", "countdown", 7, "/"],
  ["", "alarm", 7, "/"],
  ["", "localAlarm", 7, "/"],
  ["", "longPress", 7, "/"],
  ["", "armDisarm", 7, "/"],
  ["", "updates", 7, "/updates"],
  ["", "backup", 7, "/backup"],
  ["", "newClient", null, "/people"],
  ["", "scheduleMissedOrHeldBack", 7, "/schedules"],
  ["", "tamper", 7, "/device/7"],
  ["", "hub", 7, "/device/7"],
  ["", "disk", null, "/status"],
  ["", "hub", null, "/status"],
  ["", "jamming", null, "/status"],
  ["", "stateUnexpected", null, "/devices"],
] as const satisfies readonly (readonly [string, NotificationCategory, number | null, string])[];

test.each(cases)(
  "kind %j and category %s for device %j opens %s",
  (kind, category, device, route) => {
    expect(notificationTarget({ kind, category, device })).toBe(route);
  },
);
