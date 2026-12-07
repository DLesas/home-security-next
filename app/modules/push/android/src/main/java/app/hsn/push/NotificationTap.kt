package app.hsn.push

import android.app.PendingIntent
import android.content.Context
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.service.NotificationsService
import java.util.UUID
import org.json.JSONObject

/** Sends Android's default notification response to the same Expo listener as iOS. */
internal fun notificationTap(context: Context, fields: Map<String, Any> = emptyMap()): PendingIntent {
  val content = NotificationContent.Builder().setBody(JSONObject(fields)).build()
  // Each posted alert needs its own PendingIntent, even when the route is the same.
  val request = NotificationRequest(UUID.randomUUID().toString(), content, null)
  return NotificationsService.createNotificationResponseIntent(
    context,
    Notification(request),
    NotificationAction(NotificationResponse.DEFAULT_ACTION_IDENTIFIER, null, true),
  )
}
