import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  getLastNotificationResponse,
} from "expo-notifications/build/NotificationsEmitter";
import { router, useNavigationContainerRef } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { notificationTapTarget } from "./notification-tap-target";

/** Follows the latest system alert after the unlocked navigator and app are both ready. */
export function useNotificationTap(enabled: boolean): void {
  const navigation = useNavigationContainerRef();
  useEffect(() => {
    if (!enabled) return;

    /** Reads Expo's retained response so startup, resume and the listener consume it once. */
    function openLatest() {
      if (AppState.currentState !== "active" || !navigation.isReady()) return;
      const target = notificationTapTarget(
        getLastNotificationResponse(),
        DEFAULT_ACTION_IDENTIFIER,
      );
      if (target === null) return;
      clearLastNotificationResponse();
      router.navigate(target);
    }

    const response = addNotificationResponseReceivedListener(openLatest);
    const activity = AppState.addEventListener("change", openLatest);
    const removeNavigationListener = navigation.addListener("state", openLatest);
    openLatest();
    return () => {
      response.remove();
      activity.remove();
      removeNavigationListener();
    };
  }, [enabled, navigation]);
}
