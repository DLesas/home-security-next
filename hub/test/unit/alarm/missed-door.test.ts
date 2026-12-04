import { describe, expect, test } from "bun:test";
import { MessageType } from "@hsn/protocol";
import { ArmState } from "../../../src/core/model/rows.ts";
import { mono } from "../../../src/core/model/time.ts";
import { MODULES } from "../../../src/core/step.ts";
import {
  Bench,
  benchSensors,
  heartbeat,
  SECOND,
  sensorRow,
  sensorSnapshot,
  snapshotFrom,
} from "../../scenarios/sensors/bench.ts";
import { standIns } from "../../scenarios/sensors/stand-ins.ts";

/** One sensor through the real alarm and notify modules, with an initial closed report. */
function closedSensor(arm: ArmState): Bench {
  const sensors = benchSensors(1);
  const sensor = sensors[0] ?? expect.unreachable("no sensor");
  const b = new Bench(sensors, { stand: standIns({ alarm: MODULES.alarm.handle }) });
  b.boot(sensorSnapshot(sensors, 5, { configs: [sensorRow(sensor.device, 5, { arm })] }));
  report(b, MessageType.DoorChanged, 1, 100, 10 * SECOND);
  return b;
}

/** Sends a closed reading that names the given change count. */
function report(
  b: Bench,
  type: typeof MessageType.Heartbeat | typeof MessageType.DoorChanged,
  changeCount: number,
  counter: number,
  end: number,
  eventAgeSeconds = 0,
): void {
  const reading = heartbeat({ doorChangeCount: changeCount, eventAgeSeconds });
  if (reading.type !== MessageType.Heartbeat) return expect.unreachable("not a heartbeat");
  b.hear(b.seal(0, { ...reading, type }, counter), mono(end), 5);
}

/** The notices caused by missed door changes. */
function missedNotices(b: Bench) {
  return b
    .records()
    .flatMap((r) =>
      r.kind === "notification" && r.row.kind === "door_changes_missed" ? [r.row] : [],
    );
}

/** Reads the decision's raw timestamp slots without using the production decoder. */
function recordedBounds(b: Bench): readonly [bigint, bigint] {
  const detail = b.decisions("door_changes_missed").at(-1)?.detail;
  if (detail?.length !== 16)
    return expect.unreachable("expected two timestamp slots in decision detail");
  const bounds = new DataView(detail.buffer, detail.byteOffset, detail.byteLength);
  return [bounds.getBigUint64(0, true), bounds.getBigUint64(8, true)];
}

describe("missed door changes", () => {
  test.each([
    ["a door report", MessageType.DoorChanged, 7, 1],
    ["a heartbeat", MessageType.Heartbeat, 0, 2],
  ] as const)("%s records the window and only notifies while armed", (_name, type, age, count) => {
    for (const arm of [ArmState.Armed, ArmState.Disarmed]) {
      const b = closedSensor(arm);
      report(b, MessageType.Heartbeat, 1, 102, 12 * SECOND);
      // This accepted late packet, rather than the one with the highest counter, is the lower bound.
      report(b, MessageType.Heartbeat, 1, 101, 20 * SECOND);
      const from = b.world.now.wall;
      report(b, type, 3, 103, 40 * SECOND, age);
      const to = b.world.now.wall - 30 - age * 1000;

      const rows = b.decisions("door_changes_missed");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.value).toBe(count);
      expect(recordedBounds(b)).toEqual([BigInt(from), BigInt(to)]);
      expect(missedNotices(b)).toHaveLength(arm === ArmState.Armed ? 1 : 0);
      if (arm === ArmState.Armed) {
        expect(missedNotices(b)[0]).toMatchObject({
          category: "stateUnexpected",
          critical: true,
          causeSeq: rows[0]?.seq,
        });
      }
      expect(b.decisions("countdown_started")).toHaveLength(0);
      expect(b.decisions("alarm")).toHaveLength(0);
      expect(b.messages("sirenIntent")).toHaveLength(0);
    }
  });

  test("after restart the window starts at the sensor's saved reception time", () => {
    const first = closedSensor(ArmState.Armed);
    const from = first.world.now.wall;
    const base = sensorSnapshot(first.sensors, 5, {
      configs: [...first.world.state.sensors.sensors.values()].map((entry) => entry.config),
    });
    const snapshot = snapshotFrom(base, first.world.writer.commits);
    const restarted = new Bench(first.sensors, {
      stand: standIns({ alarm: MODULES.alarm.handle }),
    });
    restarted.world.setWall(from + 30_000, true);
    restarted.boot(snapshot, 2);

    report(restarted, MessageType.DoorChanged, 3, 101, 10 * SECOND, 2);

    expect(recordedBounds(restarted)).toEqual([BigInt(from), BigInt(from + 38_000)]);
    expect(missedNotices(restarted)).toHaveLength(1);
  });

  test("critical missed-door notices for one sensor are limited to one per ten minutes", () => {
    const b = closedSensor(ArmState.Armed);
    const first = 40 * SECOND;
    const tenMinutes = 10 * 60 * SECOND;
    report(b, MessageType.DoorChanged, 3, 101, first);
    expect(missedNotices(b)).toHaveLength(1);
    report(b, MessageType.DoorChanged, 5, 102, first + tenMinutes - 1_000);
    expect(missedNotices(b)).toHaveLength(1);
    report(b, MessageType.DoorChanged, 7, 103, first + tenMinutes);
    expect(b.decisions("door_changes_missed")).toHaveLength(3);
    expect(missedNotices(b)).toHaveLength(2);
  });
});
