/** Registers lock-screen Disarm independently of the root layout and app lock. */
import { AppRegistry, AppState } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { router } from "expo-router";
import { navigationRef } from "expo-router/build/global-state/navigationRef";

interface Tap {
  hub: string;
  tag: string;
  tapMs: number;
}
type PushAction = ({ action: "disarm" } & Tap) | { action: "armAway" };
interface ActionBridge {
  actionEvents?: boolean;
  finish(tag: string, tapMs: number, ok: boolean): Promise<void>;
  addListener(name: "onPushAction", listener: (action: PushAction) => void): void;
}

/** Sends Disarm through the shared IK path, or opens Home to confirm Arm away in the app. */
export function installPushAction(send: (hub: string, deadline: number) => Promise<boolean>): void {
  const bridge = requireOptionalNativeModule<ActionBridge>("HomePush");
  if (!bridge) return;

  /** Runs the action once and asks native code to replace the tapped alert with its outcome. */
  async function disarm(tap: Tap): Promise<void> {
    const delivered = await send(tap.hub, tap.tapMs + 28_000).catch(() => false);
    await bridge?.finish(tap.tag, tap.tapMs, delivered);
  }

  /** Brings an already-running navigator to Home once the OS activates the app. */
  function openHome(): void {
    // A cold scene starts on Home. A warm scene may still be transitioning to active.
    if (!navigationRef.isReady()) return;
    if (AppState.currentState === "active") {
      router.navigate("/");
      return;
    }
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      sub.remove();
      router.navigate("/");
    });
  }

  if (bridge.actionEvents) {
    bridge.addListener("onPushAction", (action) => {
      if (action.action === "disarm") void disarm(action);
      else openHome();
    });
  } else {
    AppRegistry.registerHeadlessTask("HomePushDisarm", () => disarm);
  }
}
