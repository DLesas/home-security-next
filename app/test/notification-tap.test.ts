/** Checks which system responses should reach the router. */
import { expect, test } from "bun:test";
import { notificationTapTarget } from "../src/platform/notification-tap-target";

const DEFAULT_ACTION = "expo.modules.notifications.actions.DEFAULT";

/** Shapes the action and data as Expo delivers them after a tap. */
function response(data: Record<string, unknown>, actionIdentifier = DEFAULT_ACTION) {
  return { actionIdentifier, notification: { request: { content: { data } } } };
}

test.each([
  [{ kind: "wifi_not_joined", category: "hub", device: 2 }, "/site"],
  [{ kind: "tamper_opened", category: "tamper", device: 4294967295 }, "/device/4294967295"],
  [{ kind: "hub_unreachable", category: "hub" }, "/status"],
  [{ kind: "hub_unreachable", category: "hub", device: null }, "/status"],
  [{}, "/notifications"],
  [{ kind: "wifi_not_joined", category: "unknown" }, "/notifications"],
  [{ kind: "tamper_opened", category: "tamper", device: "2" }, "/notifications"],
] as const)("system notification data %j opens %s", (data, target) => {
  expect(notificationTapTarget(response(data), DEFAULT_ACTION)).toBe(target);
});

test.each(["disarm", "armAway", "dismiss"])("%s does not route as a body tap", (action) => {
  expect(
    notificationTapTarget(response({ kind: "alarm", category: "alarm" }, action), DEFAULT_ACTION),
  ).toBeNull();
});

test("no retained system response does not navigate", () => {
  expect(notificationTapTarget(null, DEFAULT_ACTION)).toBeNull();
});
