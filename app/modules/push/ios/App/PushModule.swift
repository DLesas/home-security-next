import ExpoModulesCore
import Foundation

public final class PushModule: Module {
  /// Matches the Android bridge and uses Expo's existing native device-token callbacks.
  public func definition() -> ModuleDefinition {
    Name("HomePush")
    Constant("configured") {
      #if targetEnvironment(simulator)
        false
      #else
        Bundle.main.object(forInfoDictionaryKey: "HomePushAPNsEnvironment") != nil
      #endif
    }
    Constant("tokenProvider") {
      [
        "type": "ios",
        "platform": "apns",
        "environment": Bundle.main.object(forInfoDictionaryKey: "HomePushAPNsEnvironment")
          as? String ?? "development",
      ]
    }
    Constant("criticalAlerts") {
      Bundle.main.object(forInfoDictionaryKey: "HomePushCriticalAlerts") as? Bool == true
    }
    Constant("actionEvents") { true }
    Events(PushActions.event)
    OnStartObserving(PushActions.event) { [weak self] in
      DispatchQueue.main.async { [weak self] in
        PushActions.shared.observe { [weak self] payload in
          self?.sendEvent(PushActions.event, payload)
        }
      }
    }
    OnStopObserving(PushActions.event) {
      DispatchQueue.main.async { PushActions.shared.observe(nil) }
    }
    AsyncFunction("finish") { (tag: String, tapMs: Double, ok: Bool) in
      MainActor.assumeIsolated { PushActions.shared.finish(tag, tapMs, ok) }
    }.runOnQueue(.main)
    AsyncFunction("keys") { (hub: String) in try PushStore().keys(hub) }
    AsyncFunction("writeKeys") { (hub: String, keys: Fields) in try PushStore().writeKeys(hub, keys)
    }
    AsyncFunction("arm") { (hub: String, armed: Bool) in try PushStore().arm(hub, armed) }
    AsyncFunction("homes") { (names: [String: String]) in try PushStore().homes(names) }
    AsyncFunction("remove") { (hub: String) in try PushStore().remove(hub) }
  }
}
