/**
 * A hub restart across one sensor's cycle (hub-design.md section 7, "The count is compared only
 * when it can be"; D114, D148), on the whole hub: see `door-count-restart-sweep.ts` for the cycle
 * and how what really happened is worked out. Each run says what the hub should record before it
 * runs, then compares.
 *
 * The cases kept: every one where the sensor lost its power (the count is cleared, and a restart
 * could bring back the old one), and, for a reset and for no restart, the moments around the
 * Started and a lost closing, after a power cut. `HSN_DOOR_SWEEP=full` runs all 72.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { MessageType } from "@hsn/protocol";
import { mono } from "../../../src/core/model/time.ts";
import type { StagedEffect } from "../../../src/ports/writer.ts";
import { Home, idOf, MINUTE, SECOND } from "../../world/home.ts";
import {
  ALL_CASES,
  beyondTheDesign,
  caseName,
  expected,
  runCase,
  type SweepCase,
  truth,
} from "./door-count-restart-sweep.ts";

const KEPT_MOMENTS: readonly SweepCase["moment"][] = [
  "afterStarted",
  "afterFirstStatus",
  "beforeClose",
];

const CASES: readonly SweepCase[] =
  process.env.HSN_DOOR_SWEEP === "full"
    ? ALL_CASES
    : ALL_CASES.filter(
        (c) => c.start === "powerLoss" || (c.stop === "cut" && KEPT_MOMENTS.includes(c.moment)),
      );

describe("a hub restart across one sensor cycle", () => {
  test("every case has a truth, and the cases beyond the design are a change really missed", () => {
    for (const c of ALL_CASES) {
      const real = truth(c);
      expect(real.isOk() ? "ok" : real.error).toBe("ok");
      if (beyondTheDesign(c))
        expect(real.unwrapOr({ missed: [], stateUnexpected: 0 }).missed).not.toEqual([]);
    }
  });

  test.each(CASES.map((c) => [caseName(c), c] as const))("%s", async (_name, c) => {
    const should = expected(c);
    const got = await runCase(c);
    expect(got.isOk() ? got.value : got.error).toEqual(should.isOk() ? should.value : should.error);
  });
});

const homes: Home[] = [];
afterAll(() => {
  for (const home of homes) home.close();
});

/**
 * The settings version byte of the reading written with each Started from device `name`: the
 * `device_state` row staged in the same turn, before the Started's `rx` record, and committed
 * with it (Started is written now).
 */
function versionsSavedWithStarted(home: Home, name: string): readonly (number | undefined)[] {
  const id = idOf(home, name);
  /** The reading of a `device_state` upsert for the device, or null when `item` is not one. */
  const savedReading = (item: StagedEffect): Uint8Array | undefined | null =>
    item.kind === "write" &&
    item.op.table === "device_state" &&
    item.op.op === "upsert" &&
    item.op.row.deviceId === id
      ? (item.op.row.reading ?? undefined)
      : null;
  return home.commitLog.flatMap(({ items }) =>
    items.flatMap((item, i) => {
      const started =
        item.kind === "record" &&
        item.record.kind === "rx" &&
        item.record.row.deviceId === id &&
        item.record.row.type === MessageType.Started;
      const saved = items
        .slice(0, i)
        .map(savedReading)
        .filter((reading) => reading !== null);
      return started && saved.length > 0 ? [saved.at(-1)?.[0]] : [];
    }),
  );
}

describe("the reading a Started leaves", () => {
  test("a sensor's after a power loss says settings version 0; a siren's is as it was", async () => {
    const home = await Home.create({ name: "readings", sensors: 1, sirens: 1, gateways: 1 });
    homes.push(home);
    expect(home.advanceTo(5 * MINUTE).isOk()).toBe(true);
    home.sensor("door-1")?.restart(mono(home.now + SECOND), "powerLoss");
    home.siren("siren-1")?.restart("powerOn", mono(home.now));
    expect(home.advanceBy(10 * SECOND).isOk()).toBe(true);

    // The first Started of each came with no reading saved yet; the second after a power-on.
    expect(versionsSavedWithStarted(home, "door-1")).toEqual([undefined, 0]);
    expect(versionsSavedWithStarted(home, "siren-1")).toEqual([undefined, 1]);
  });
});
