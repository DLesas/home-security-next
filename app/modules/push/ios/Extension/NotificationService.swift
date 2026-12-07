import Foundation
import UserNotifications
import os

/// Gives iOS the authenticated notification before the service extension's deadline expires.
final class NotificationService: UNNotificationServiceExtension {
  private let logger = Logger(subsystem: "HomePush", category: "Service")
  private let lock = NSLock()
  private var completion: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?
  private static let placeholder = NSLocalizedString(
    "push.placeholder", value: "Open the app to see this alert.", comment: "Sealed alert fallback")

  /// Authenticates and renders on a worker, keeping the fail-closed placeholder ready for expiry.
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler handler: @escaping (UNNotificationContent) -> Void
  ) {
    logger.debug("Notification service invoked")
    let placeholder = UNMutableNotificationContent()
    placeholder.body = Self.placeholder
    placeholder.sound = .default
    lock.lock()
    completion = handler
    fallback = placeholder
    lock.unlock()
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { [self] settings in
      guard
        let (content, replace) = try? render(
          request, criticalAllowed: settings.criticalAlertSetting == .enabled)
      else {
        finish()
        return
      }
      guard !replace.isEmpty else {
        finish(content)
        return
      }
      center.getDeliveredNotifications { [self] delivered in
        let removed = delivered.compactMap { notification -> String? in
          let other = notification.request
          guard other.identifier != request.identifier,
            let tag = other.content.userInfo[ActionReceipt.tagField] as? String,
            replace.contains(tag)
          else { return nil }
          return other.identifier
        }
        center.removeDeliveredNotifications(withIdentifiers: removed)
        finish(content)
      }
    }
  }

  /// Keeps Apple from restoring the original content on a timeout.
  override func serviceExtensionTimeWillExpire() {
    finish()
  }

  /// Completes exactly once even if the system's expiry races settings or delivery callbacks.
  private func finish(_ content: UNNotificationContent? = nil) {
    lock.lock()
    let handler = completion
    let result = content ?? fallback
    completion = nil
    fallback = nil
    lock.unlock()
    if let handler, let result { handler(result) }
  }

  /// Applies the receiver rules under the same lock the bridge uses for home removal.
  private func render(
    _ request: UNNotificationRequest, criticalAllowed: Bool
  ) throws -> (UNNotificationContent, Set<String>)? {
    guard let h = request.content.userInfo["h"] as? String, let words = AlertWords.load()
    else { return nil }
    let store = try PushStore()
    return try store.locked {
      guard
        let alert = try Envelope.open(
          h,
          lookup: { id in
            try Envelope.target(id, in: store.registrations())
          }, categories: words.categoryNames)
      else { return nil }

      var state = try store.state()
      var home = state.homes[alert.hub] ?? HomeState()
      guard let decision = home.display(alert) else {
        // iOS requires content unless Apple grants notification filtering.
        let repeated = UNMutableNotificationContent()
        repeated.body = Self.placeholder
        repeated.interruptionLevel = .passive
        return (repeated, [])
      }

      let name = state.names[alert.hub].flatMap { $0.isEmpty ? nil : $0 }
      let (title, body) = words.text(
        alert, home: state.names.count > 1 ? name : nil,
        received: Int64(Date().timeIntervalSince1970 * 1_000))
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      if decision.critical {
        content.interruptionLevel = criticalAllowed ? .critical : .timeSensitive
        content.sound = criticalAllowed ? .defaultCritical : .default
      } else {
        content.interruptionLevel = .active
        content.sound = .default
      }
      let receipt = alert.action.map {
        ActionReceipt(
          request: request.identifier, nonce: UUID().uuidString, action: $0, seq: alert.seq)
      }
      // Expo Notifications reads remote content data from the local userInfo's body entry.
      var data: Fields = [ActionReceipt.tagField: decision.tag, "body": alert.tapFields]
      if let receipt {
        content.categoryIdentifier = receipt.category
        data[ActionReceipt.receiptField] = receipt.nonce
      }
      content.userInfo = data
      home.record(alert)
      home.attach(receipt, to: decision)
      state.homes[alert.hub] = home

      // Once recorded, this content is also the best attempt if the replacement callback runs late.
      lock.lock()
      defer { lock.unlock() }
      guard completion != nil else { return nil }
      try store.save(state)
      fallback = content
      return (content, Set([decision.tag, decision.cancel].compactMap { $0 }))
    }
  }
}
