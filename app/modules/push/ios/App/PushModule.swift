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
    Constant("environment") {
      Bundle.main.object(forInfoDictionaryKey: "HomePushAPNsEnvironment") as? String
    }
    // The notification action handler is wired when the OS categories are installed.
    AsyncFunction("finish") { (_: String, _: Double, _: Bool) in }
    AsyncFunction("keys") { (hub: String) in try PushStore().keys(hub) }
    AsyncFunction("writeKeys") { (hub: String, keys: Fields) in try PushStore().writeKeys(hub, keys)
    }
    AsyncFunction("arm") { (hub: String, armed: Bool) in try PushStore().arm(hub, armed) }
    AsyncFunction("homes") { (names: [String: String]) in try PushStore().homes(names) }
    AsyncFunction("remove") { (hub: String) in try PushStore().remove(hub) }
  }
}
