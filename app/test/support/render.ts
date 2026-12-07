/**
 * Renders the app's components to HTML under `bun test`, through React Native Web, as the web
 * build does: `react-native` loads as `react-native-web` (`native-web.ts`) for the imports that
 * follow, and `expo-router` as a stand-in whose `Link` records navigation (the router itself runs
 * only in the build, where the browser check covers it).
 */
import { mock } from "bun:test";
import {
  cloneElement,
  createElement,
  isValidElement,
  type ReactNode,
  useSyncExternalStore,
} from "react";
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

/** Follows a link through the test router, including the press handler set on the link. */
function TestLink({
  href,
  asChild,
  accessibilityLabel,
  onPress,
  children,
}: {
  href: string;
  asChild?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  children: ReactNode;
}) {
  /** Uses the route instead of letting the test DOM open a new page. */
  function follow(event: { preventDefault: () => void }) {
    event.preventDefault();
    onPress?.();
    testRouter.push(href);
  }
  return asChild === true && isValidElement<{ href: string; onPress: typeof follow }>(children)
    ? cloneElement(children, { href, onPress: follow })
    : createElement(
        "a",
        { href, role: "link", "aria-label": accessibilityLabel, onClick: follow },
        children,
      );
}

await mock.module("react-native", () => nativeWeb);
await mock.module("expo-router", () => ({
  router: testRouter,
  Link: TestLink,
  /** The stand-in has no route parameters. */
  useLocalSearchParams: () => ({}),
  /** The stand-in serves the root route. */
  usePathname: () => "/",
  /** Lets a mounted route lose or regain focus without remounting. */
  useIsFocused: () => useSyncExternalStore(subscribeToFocus, screenFocused, screenFocused),
}));
