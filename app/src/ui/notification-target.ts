import type { NotificationCategory } from "@hsn/protocol/app";

const TARGETS = {
  sensorSilentWhileDisarmed: "/devices",
  sirenPathLost: "/devices",
  gatewayOffline: "/devices",
  batteryLow: "/devices",
  armDisarm: "/",
  updates: "/updates",
  countdown: "/",
  alarm: "/",
  localAlarm: "/",
  tamper: "/devices",
  longPress: "/",
  sensorSilentWhileArmed: "/devices",
  sirenSilent: "/devices",
  jamming: "/status",
  scheduleMissedOrHeldBack: "/schedules",
  disk: "/status",
  newClient: "/people",
  backup: "/backup",
  hub: "/status",
  stateUnexpected: "/devices",
} as const satisfies Record<NotificationCategory, string>;

/** Opens the page responsible for the alert, using its device when the category can name one. */
export function notificationTarget(n: {
  kind: string;
  category: NotificationCategory;
  device: number | null;
}): string {
  if (n.kind === "wifi_not_joined" || n.kind === "hub_network_changed") return "/site";
  const target = TARGETS[n.category];
  return (target === "/status" || target === "/devices") && n.device !== null
    ? `/device/${n.device}`
    : target;
}
