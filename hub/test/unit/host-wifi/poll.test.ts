import { expect, test } from "bun:test";
import type { HostNetwork } from "../../../src/core/model/events.ts";
import type { NetworkRead } from "../../../src/shell/host-wifi/parsers.ts";
import { hostNetworkPoll } from "../../../src/shell/host-wifi/poll.ts";

test("an unchanged read or a failure adds no core input, and warnings are hourly", async () => {
  const changes: HostNetwork[] = [];
  const warnings: string[] = [];
  const wifi = { kind: "wifi", name: Uint8Array.of(65), band: "5", security: "personal" } as const;
  let network: NetworkRead = wifi;
  let now = 0;
  const poll = hostNetworkPoll(
    () => Promise.resolve(network),
    (next) => changes.push(next),
    (why) => warnings.push(why),
    () => now,
    () => false,
  );
  await poll();
  network = { ...wifi, name: Uint8Array.of(65) };
  await poll();
  network = { kind: "unknown", why: "unavailable" };
  await poll();
  now = 3_599_999;
  await poll();
  expect(warnings).toEqual(["unavailable"]);
  now++;
  await poll();
  expect(warnings).toEqual(["unavailable", "unavailable"]);
  network = wifi;
  await poll();
  network = { ...wifi, name: Uint8Array.of(66) };
  await poll();
  network = { kind: "cable" };
  await poll();
  expect(changes).toEqual([wifi, { ...wifi, name: Uint8Array.of(66) }, { kind: "cable" }]);
});

test("an observation in flight is not overlapped or delivered after shutdown", async () => {
  const reading = Promise.withResolvers<NetworkRead>();
  let reads = 0;
  let changes = 0;
  let stopped = false;
  const poll = hostNetworkPoll(
    () => {
      reads++;
      return reading.promise;
    },
    () => {
      changes++;
    },
    () => undefined,
    () => 0,
    () => stopped,
  );
  const pending = poll();
  await poll();
  expect(reads).toBe(1);
  stopped = true;
  reading.resolve({ kind: "none" });
  await pending;
  await poll();
  expect(reads).toBe(1);
  expect(changes).toBe(0);
});
