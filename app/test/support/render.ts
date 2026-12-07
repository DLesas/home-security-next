/**
 * Renders the app's components to HTML under `bun test`, through React Native Web, as the web
 * build does: `react-native` loads as `react-native-web` (`native-web.ts`) for the imports that
 * follow, and `expo-router` as a stand-in whose `Link` is a plain link (the router itself runs
 * only in the build, where the browser check covers it).
 */
import { mock } from "bun:test";
import { createElement, useSyncExternalStore } from "react";
import { nativeWeb } from "./native-web";

/** Records destinations requested by the route components under Bun. */
export const testRouter = {
  push: mock<(path: string) => void>(),
  replace: mock<(path: string) => void>(),
};

let focused = true;
const focusListeners = new Set<() => void>();

/** Changes route focus for mounted screens. */
export function setScreenFocus(next: boolean) {
  focused = next;
  for (const notify of focusListeners) notify();
}

/** Notifies the route focus hook when the test changes focus. */
function subscribeToFocus(notify: () => void) {
  focusListeners.add(notify);
  return () => {
    focusListeners.delete(notify);
  };
}

/** Gives the current route focus to the router stand-in. */
const screenFocused = () => focused;

await mock.module("react-native", () => nativeWeb);
await mock.module("expo-router", () => ({
  router: testRouter,
  /** Render the router's link as the web build does. */
  Link: ({ href, children }: { href: string; children: React.ReactNode }) =>
    createElement("a", { href }, children),
  /** The stand-in has no route parameters. */
  useLocalSearchParams: () => ({}),
  /** The stand-in serves the root route. */
  usePathname: () => "/",
  /** Lets a mounted route lose or regain focus without remounting. */
  useIsFocused: () => useSyncExternalStore(subscribeToFocus, screenFocused, screenFocused),
}));
