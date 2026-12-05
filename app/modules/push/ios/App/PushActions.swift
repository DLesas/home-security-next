import Expo
import ExpoModulesCore
import ExpoNotifications
import Foundation
import React
import UIKit
import UserNotifications
import os

/// Installs the notification responder before a cold tap can reach Expo's notification manager.
public final class PushActionSubscriber: ExpoAppDelegateSubscriber {
  /// Registers the buttons and retains their responder for the lifetime of the process.
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    NotificationCenterManager.shared.addDelegate(PushActionResponder())
    return true
  }
}

/// Receives actions alongside Expo's token listener and content delegates.
private final class PushActionResponder: NotificationDelegate {
  /// Uses a foreground button for Arm away and an unlocked-after-first-unlock background Disarm.
  init() {
    let words = AlertWords.load()
    let disarm = UNNotificationAction(
      identifier: "disarm", title: words?.word("disarm") ?? "Disarm")
    let armAway = UNNotificationAction(
      identifier: "armAway", title: words?.word("armAway") ?? "Arm away", options: .foreground)
    let categories = [
      UNNotificationCategory(
        identifier: ActionReceipt.disarmCategory,
        actions: [disarm], intentIdentifiers: []),
      UNNotificationCategory(
        identifier: ActionReceipt.armAwayCategory,
        actions: [armAway], intentIdentifiers: []),
    ]
    let center = UNUserNotificationCenter.current()
    center.getNotificationCategories { existing in
      center.setNotificationCategories(
        existing.filter { item in
          !categories.contains(where: { $0.identifier == item.identifier })
        }.union(categories))
    }
  }

  /// Accepts only a live receipt minted after decryption and binds Disarm to that receipt's home.
  func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void)
    -> Bool
  {
    let request = response.notification.request
    let action = response.actionIdentifier
    guard action == "disarm" || action == "armAway",
      let tag = request.content.userInfo[ActionReceipt.tagField] as? String,
      let nonce = request.content.userInfo[ActionReceipt.receiptField] as? String
    else { return false }

    // Expo's notification manager answers the OS after this callback returns.
    let receive = { @MainActor in
      guard
        let hub = try? PushStore().claimAction(
          tag: tag, request: request.identifier,
          nonce: nonce, action: action)
      else { return }
      if action == "armAway" {
        PushActions.shared.openHome()
      } else {
        PushActions.shared.begin(hub: hub, request: request.identifier)
      }
    }
    if Thread.isMainThread {
      MainActor.assumeIsolated(receive)
    } else {
      DispatchQueue.main.sync(execute: receive)
    }
    return true
  }
}

@MainActor
final class PushActions {
  static let shared = PushActions()
  nonisolated static let event = "onPushAction"

  private struct Tap {
    let hub: String
    let wall: Double
    let started: TimeInterval
    let background: UIBackgroundTaskIdentifier
    var sent = false
  }

  private var pending: [String: Tap] = [:]
  private var homeRequested = false
  private var send: ((Fields) -> Void)?

  /// Drains cold-start taps once the app's JS handler is listening.
  func observe(_ send: ((Fields) -> Void)?) {
    self.send = send
    for request in Array(pending.keys) { dispatch(request) }
    dispatchHome()
  }

  /// Starts one bounded background execution and wakes the existing React Native host if needed.
  func begin(hub: String, request: String) {
    guard pending[request] == nil else { return }
    let app = UIApplication.shared
    let now = Date().timeIntervalSince1970 * 1_000
    let background = app.beginBackgroundTask(withName: "HomePushDisarm") {
      Task { @MainActor in Self.shared.finish(request, now, false) }
    }
    pending[request] = Tap(
      hub: hub, wall: now,
      started: ProcessInfo.processInfo.systemUptime, background: background)
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
      self?.finish(request, now, false)
    }
    if send == nil, let provider = app.delegate as? ExpoReactNativeFactoryProvider,
      provider.window == nil, let factory = provider.reactNativeFactory
    {
      factory.rootViewFactory.initializeReactHost(
        launchOptions: nil,
        bundleConfiguration: factory.bundleConfiguration,
        devMenuConfiguration: factory.devMenuConfiguration ?? .default())
    }
    dispatch(request)
  }

  /// Queues navigation while UIKit is bringing the app and its React scene forward.
  func openHome() {
    homeRequested = true
    dispatchHome()
  }

  /// Delivers navigation only after the JS listener is attached.
  private func dispatchHome() {
    guard homeRequested, let send else { return }
    homeRequested = false
    send(["action": "armAway"])
  }

  /// Hands a pending tap to the same TypeScript IK flow as Android, at most once.
  private func dispatch(_ request: String) {
    guard let send, let tap = pending[request], !tap.sent else { return }
    pending[request]?.sent = true
    send(["action": "disarm", "hub": tap.hub, "tag": request, "tapMs": tap.wall])
  }

  /// Replaces the tapped notification with the outcome and releases the OS background lease.
  func finish(_ request: String, _ wall: Double, _ ok: Bool) {
    guard let tap = pending[request], tap.wall == wall else { return }
    pending.removeValue(forKey: request)
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: [request])
    let content = UNMutableNotificationContent()
    let words = AlertWords.load()
    content.body =
      ok
      ? (words?.word("succeeded") ?? "Disarmed.")
      : (words?.word("failed") ?? "Could not reach the hub. Open the app to disarm.")
    content.sound = .default
    center.add(UNNotificationRequest(identifier: request, content: content, trigger: nil)) { _ in
      DispatchQueue.main.async {
        if tap.background != .invalid { UIApplication.shared.endBackgroundTask(tap.background) }
      }
    }
    #if DEBUG
      let elapsed = Int((ProcessInfo.processInfo.systemUptime - tap.started) * 1_000)
      Logger(subsystem: "HomePush", category: "Actions").debug(
        "Disarm ok=\(ok) elapsedMs=\(elapsed)")
    #endif
  }
}
