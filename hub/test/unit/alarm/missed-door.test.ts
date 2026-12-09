import { describe, expect, test } from "bun:test";
import { type MessageOf, MessageType, Role } from "@hsn/protocol";
import { ArmState } from "../../../src/core/model/rows.ts";
import { mono } from "../../../src/core/model/time.ts";
import { MODULES } from "../../../src/core/step.ts";
import {
  Bench,
  benchSensors,
  flags,
  heartbeat,
  SECOND,
  sensorRow,
  sensorSnapshot,
  snapshotFrom,
} from "../../scenarios/sensors/bench.ts";
import { standIns } from "../../scenarios/sensors/stand-ins.ts";

const POWER_ON: MessageOf<typeof MessageType.Started> = {
  type: MessageType.Started,
  role: Role.Sensor,
  firmwareVersion: { major: 1, minor: 0, patch: 0 },
  resetCause: 1,
  lastFatalError: 0,
  settingsVersion: 0,
};

/** One sensor through the real alarm and notify modules, with an initial closed report. */
function closedSensor(arm: ArmState, changeCount = 1): Bench {
  const sensors = benchSensors(1);
  const sensor = sensors[0] ?? expect.unreachable("no sensor");
  const b = new Bench(sensors, { stand: standIns({ alarm: MODULES.alarm.handle }) });
  b.boot(sensorSnapshot(sensors, 5, { configs: [sensorRow(sensor.device, 5, { arm })] }));
  report(b, MessageType.DoorChanged, changeCount, 100, 10 * SECOND);
  return b;
}

/** Sends a status reading that names the given change count. */
function report(
  b: Bench,
  type:
    typeof MessageType.Heartbeat | typeof MessageType.DoorChanged | typeof MessageType.CoverChanged,
  changeCount: number,
  counter: number,
  end: number,
  over: Pick<
    NonNullable<Parameters<typeof heartbeat>[0]>,
    "eventAgeSeconds" | "flags" | "settingsVersion"
  > = {},
): void {
  const reading = heartbeat({ ...over, doorChangeCount: changeCount });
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

/**
 * The same sensor on a hub started again from what `b` committed, with nothing staged: a clean
 * stop commits what is staged first, so this is the harder case, a power cut.
 */
function restartedFromCommits(b: Bench): Bench {
  const base = sensorSnapshot(b.sensors, 5, {
    configs: [...b.world.state.sensors.sensors.values()].map((entry) => entry.config),
  });
  const restarted = new Bench(b.sensors, { stand: standIns({ alarm: MODULES.alarm.handle }) });
  restarted.world.setWall(b.world.now.wall + 2_000, true);
  restarted.boot(snapshotFrom(base, b.world.writer.commits), 2);
  return restarted;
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
  test("a door report after sensor power loss, before Started, raises no missed-door alert", () => {
    const b = closedSensor(ArmState.Armed, 156);
    b.world.setWall(b.world.now.wall + 3 * 24 * 60 * 60 * 1000, true);
    report(b, MessageType.DoorChanged, 6, 1024, 20 * SECOND, { settingsVersion: 0 });
    b.hear(b.seal(0, POWER_ON, 1025), mono(21 * SECOND), 5);

    expect({
      missed: b.decisions("door_changes_missed").map((row) => row.value),
      notices: b.records().filter((row) => row.kind === "notification").length,
    }).toEqual({ missed: [], notices: 0 });
  });

  test.each([
    { name: "an open door warns once", doorOpen: true, settingsVersion: 0, heartbeats: 1 },
    { name: "a closed door gives no warning", doorOpen: false, settingsVersion: 0, heartbeats: 1 },
    {
      name: "a second open heartbeat gives no repeat",
      doorOpen: true,
      settingsVersion: 0,
      heartbeats: 2,
    },
    {
      name: "an open door also warns with settings",
      doorOpen: true,
      settingsVersion: 1,
      heartbeats: 1,
    },
  ])("after a cold Started, $name", ({ doorOpen, settingsVersion, heartbeats }) => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(b.seal(0, POWER_ON, 1024), mono(20 * SECOND), 5);

    for (let i = 0; i < heartbeats; i++) {
      report(b, MessageType.Heartbeat, 7, 1025 + i, (40 + i * 20) * SECOND, {
        flags: flags({ doorOpen }),
        settingsVersion,
      });
      const unexpected = b.decisions("door_state_unexpected");
      const notices = b.records().flatMap((r) => (r.kind === "notification" ? [r.row] : []));

      expect(unexpected).toHaveLength(doorOpen ? 1 : 0);
      expect(b.decisions("door_changes_missed")).toHaveLength(0);
      expect(notices).toHaveLength(doorOpen ? 1 : 0);
      if (doorOpen) {
        expect(notices[0]).toMatchObject({
          kind: "door_state_unexpected",
          critical: true,
          causeSeq: unexpected[0]?.seq,
        });
      }
    }
  });

  test("a software restart can retain both the count and a settings version of zero", () => {
    const b = closedSensor(ArmState.Armed, 156);
    report(b, MessageType.DoorChanged, 156, 101, 20 * SECOND, { settingsVersion: 0 });
    b.hear(b.seal(0, { ...POWER_ON, resetCause: 3 }, 1024), mono(30 * SECOND), 5);
    report(b, MessageType.DoorChanged, 157, 1025, 40 * SECOND, {
      settingsVersion: 0,
      flags: flags({ doorOpen: true }),
    });

    expect(b.decisions("door_changes_missed")).toHaveLength(0);
    expect(missedNotices(b)).toHaveLength(0);
    expect(b.decisions("countdown_started")).toHaveLength(1);
  });

  test.each([
    ["a power-on Started that already holds settings", { ...POWER_ON, settingsVersion: 1 }],
    ["a software Started with no settings", { ...POWER_ON, resetCause: 3 }],
  ] as const)("%s clears the count until the next status", (_name, started) => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(b.seal(0, started, 1024), mono(20 * SECOND), 5);
    const open = flags({ doorOpen: true });
    report(b, MessageType.CoverChanged, 7, 1025, 40 * SECOND, { flags: open });
    report(b, MessageType.Heartbeat, 7, 1026, 60 * SECOND, { flags: open });

    expect(b.decisions("door_changes_missed")).toHaveLength(0);
    expect(b.decisions("door_state_unexpected")).toHaveLength(0);
    expect(missedNotices(b)).toHaveLength(0);

    report(b, MessageType.DoorChanged, 10, 1027, 80 * SECOND);
    expect(b.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    expect(missedNotices(b)).toMatchObject([{ critical: true }]);
  });

  test("a software Started with settings preserves missed-change detection across the restart", () => {
    const b = closedSensor(ArmState.Armed, 156);
    const started = { ...POWER_ON, resetCause: 3, settingsVersion: 1 };
    b.hear(b.seal(0, started, 1024), mono(20 * SECOND), 5);
    report(b, MessageType.DoorChanged, 159, 1025, 40 * SECOND);

    expect(b.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    expect(missedNotices(b)).toMatchObject([{ critical: true }]);
  });

  test("a late cold Started and a late status with no settings leave the newest baseline intact", () => {
    const b = closedSensor(ArmState.Armed, 156);
    report(b, MessageType.DoorChanged, 157, 103, 20 * SECOND);
    b.hear(b.seal(0, POWER_ON, 101), mono(21 * SECOND), 5);
    report(b, MessageType.Heartbeat, 6, 102, 40 * SECOND, { settingsVersion: 0 });
    expect(b.decisions("device_started").map((row) => row.value)).toEqual([1]);
    report(b, MessageType.DoorChanged, 160, 104, 60 * SECOND);

    expect(b.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    expect(missedNotices(b)).toMatchObject([{ critical: true }]);
  });

  test.each([
    ["a heartbeat", MessageType.Heartbeat],
    ["a cover report", MessageType.CoverChanged],
  ] as const)("%s with no settings seeds the count and door state", (_name, type) => {
    const b = closedSensor(ArmState.Armed, 156);
    const open = flags({ doorOpen: true });
    report(b, type, 7, 1024, 20 * SECOND, { flags: open, settingsVersion: 0 });
    report(b, MessageType.Heartbeat, 7, 1025, 40 * SECOND, { flags: open });

    expect(b.decisions("door_changes_missed")).toHaveLength(0);
    expect(b.decisions("door_state_unexpected")).toHaveLength(
      type === MessageType.Heartbeat ? 1 : 0,
    );
    expect(missedNotices(b)).toHaveLength(0);

    report(b, MessageType.DoorChanged, 10, 1026, 60 * SECOND);
    expect(b.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    expect(missedNotices(b)).toMatchObject([{ critical: true }]);
  });

  test("the 255 to 0 wrap is one regular door change, and a gap after it is still detected", () => {
    const b = closedSensor(ArmState.Armed, 255);
    report(b, MessageType.DoorChanged, 0, 101, 20 * SECOND);
    expect(b.decisions("door_changes_missed")).toHaveLength(0);
    expect(missedNotices(b)).toHaveLength(0);

    report(b, MessageType.Heartbeat, 2, 102, 40 * SECOND);
    expect(b.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    expect(missedNotices(b)).toMatchObject([{ critical: true }]);
  });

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
      report(b, type, 3, 103, 40 * SECOND, { eventAgeSeconds: age });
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

    report(restarted, MessageType.DoorChanged, 3, 101, 10 * SECOND, { eventAgeSeconds: 2 });

    expect(recordedBounds(restarted)).toEqual([BigInt(from), BigInt(from + 38_000)]);
    expect(missedNotices(restarted)).toHaveLength(1);
  });

  test.each([
    ["a power-on Started", POWER_ON],
    ["a power-on Started that already holds settings", { ...POWER_ON, settingsVersion: 1 }],
    ["a Started with no settings", { ...POWER_ON, resetCause: 3 }],
  ] as const)(
    "a hub restart after %s still waits for the next status to set the count",
    (_name, started) => {
      const b = closedSensor(ArmState.Armed, 156);
      b.hear(b.seal(0, started, 1024), mono(20 * SECOND), 5);
      const restarted = restartedFromCommits(b);
      report(restarted, MessageType.Heartbeat, 0, 1025, 40 * SECOND);
      report(restarted, MessageType.DoorChanged, 1, 1026, 60 * SECOND);

      expect(restarted.decisions("door_changes_missed")).toHaveLength(0);
      expect(restarted.decisions("door_state_unexpected")).toHaveLength(0);
      expect(missedNotices(restarted)).toHaveLength(0);

      // The count set by that status is compared again: a gap after it is still found.
      report(restarted, MessageType.DoorChanged, 4, 1027, 80 * SECOND);
      expect(restarted.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
    },
  );

  test("a hub restart after a cold Started still compares the door state it last heard", () => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(b.seal(0, POWER_ON, 1024), mono(20 * SECOND), 5);
    const restarted = restartedFromCommits(b);
    report(restarted, MessageType.Heartbeat, 0, 1025, 40 * SECOND, {
      flags: flags({ doorOpen: true }),
    });

    expect(restarted.decisions("door_state_unexpected")).toHaveLength(1);
    expect(restarted.decisions("door_changes_missed")).toHaveLength(0);
  });

  test("the status that sets the count after a cold Started survives a power cut", () => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(b.seal(0, POWER_ON, 1024), mono(20 * SECOND), 5);
    report(b, MessageType.Heartbeat, 0, 1025, 40 * SECOND);
    // Only the first such status is written at once; the next is routine again.
    report(b, MessageType.Heartbeat, 0, 1026, 60 * SECOND);
    expect(b.world.writer.staged.length).toBeGreaterThan(0);
    const restarted = restartedFromCommits(b);
    report(restarted, MessageType.DoorChanged, 3, 1027, 80 * SECOND);

    expect(restarted.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
  });

  test("a status with no settings after a cold Started is not written at once", () => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(b.seal(0, POWER_ON, 1024), mono(20 * SECOND), 5);
    const commits = b.world.writer.commits.length;
    report(b, MessageType.Heartbeat, 0, 1025, 40 * SECOND, { settingsVersion: 0 });

    expect(b.world.writer.commits).toHaveLength(commits);
  });

  test("a hub restart after a Started that kept the sensor's memory keeps comparing counts", () => {
    const b = closedSensor(ArmState.Armed, 156);
    b.hear(
      b.seal(0, { ...POWER_ON, resetCause: 3, settingsVersion: 1 }, 1024),
      mono(20 * SECOND),
      5,
    );
    const restarted = restartedFromCommits(b);
    report(restarted, MessageType.DoorChanged, 159, 1025, 40 * SECOND);

    expect(restarted.decisions("door_changes_missed").map((row) => row.value)).toEqual([2]);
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
