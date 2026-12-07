import { deviceRef, notificationCategory } from "@hsn/protocol/app";
import type { NotificationResponse } from "expo-notifications";
import { notificationTarget } from "../ui/notification-target";

type TapResponse = Pick<NotificationResponse, "actionIdentifier"> & {
  notification: {
    request: { content: Pick<NotificationResponse["notification"]["request"]["content"], "data"> };
  };
};

const tapDevice = deviceRef.nullable();

/** Resolves a notification body tap, falling back when its routing fields are unreadable. */
export function notificationTapTarget(
  response: TapResponse | null,
  defaultAction: string,
): string | null {
  if (response?.actionIdentifier !== defaultAction) return null;
  const data = response.notification.request.content.data;
  const category = notificationCategory.safeParse(data?.category);
  const device = tapDevice.safeParse(data?.device ?? null);
  return typeof data?.kind === "string" && data.kind !== "" && category.success && device.success
    ? notificationTarget({ kind: data.kind, category: category.data, device: device.data })
    : "/notifications";
}
