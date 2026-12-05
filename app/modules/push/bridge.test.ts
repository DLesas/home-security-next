/** Both Expo modules are called by the same native TypeScript entry points. */
import { expect, test } from "bun:test";
import { nativeTokenSource } from "../../src/platform/push-types";

const module = new URL("./", import.meta.url);

test("iOS and Android export the same HomePush functions", async () => {
  const [android, ios] = await Promise.all([
    Bun.file(new URL("android/src/main/java/app/hsn/push/PushModule.kt", module)).text(),
    Bun.file(new URL("ios/App/PushModule.swift", module)).text(),
  ]);
  /** Reads the names declared on Expo’s native function builders. */
  const exported = (code: string) =>
    Array.from(code.matchAll(/\b(?:Async)?Function\("([^"]+)"/gu), (match) => match[1]).sort();
  expect(exported(android)).toEqual(["arm", "finish", "homes", "keys", "remove", "writeKeys"]);
  expect(exported(ios)).toEqual(exported(android));
});

test("the same token adapter returns the configured APNs environment on read and refresh", async () => {
  const initial = { type: "ios", data: "published-test-fixture" };
  const refreshed = { type: "ios", data: "replacement-test-fixture" };
  const source = nativeTokenSource(
    true,
    () => Promise.resolve(initial),
    (receive) => {
      receive(refreshed);
      return { remove: () => undefined };
    },
    { type: "ios", platform: "apns", environment: "development" },
  );
  expect(await source.read()).toEqual({
    ok: true,
    value: { platform: "apns", environment: "development", token: initial.data },
  });
  const tokens: unknown[] = [];
  source.listen((token) => tokens.push(token))();
  expect(tokens).toEqual([{ platform: "apns", environment: "development", token: refreshed.data }]);
});
