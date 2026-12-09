import { expect, test } from "bun:test";
import { currentMode } from "../../../src/core/layout/view.ts";
import { AWAY_MODE, DISARMED_MODE } from "../../../src/core/model/ids.ts";
import { ArmState, ScheduleAction } from "../../../src/core/model/rows.ts";
import { Home, NIGHT } from "./harness.ts";

const DISARMED = { mode: DISARMED_MODE, modified: false };

/** Arms the home through Away and opens its only door to start the countdown. */
function countingHome(): Home {
  const h = new Home({
    sensors: [{ name: "front" }],
    sirens: [{ name: "hall" }],
    realControl: true,
    layout: {},
  });
  expect(h.request({ op: "mode.switch", body: { mode: AWAY_MODE } })?.ok).toBe(true);
  expect(currentMode(h.world.state)).toEqual({ mode: AWAY_MODE, modified: false });
  h.door("front", true);
  expect(h.world.state.alarm.countdowns.has(h.sensor("front"))).toBe(true);
  return h;
}

test("Disarm during the entry countdown makes the mode Disarmed", () => {
  const h = countingHome();
  expect(h.request({ op: "disarm", body: { target: "mine" } })?.ok).toBe(true);
  expect(h.world.state.alarm.countdowns.size).toBe(0);
  expect(currentMode(h.world.state)).toEqual(DISARMED);
});

test("hsn disarm during the alarm makes the mode Disarmed", () => {
  const h = countingHome();
  h.advance(31_000);
  expect(h.decisions("alarm")).toHaveLength(1);
  expect(h.command({ kind: "disarm", sensors: ["front"] })).toMatchObject({
    ok: true,
    result: { disarmed: ["front"], alarmEnded: true },
  });
  expect(currentMode(h.world.state)).toEqual(DISARMED);
});

test.each([
  { other: "armed", open: false },
  { other: "waiting for its door to close", open: true },
])("Away stays modified with one sensor $other, until the last disarm", ({ open }) => {
  const h = new Home({ sensors: [{ name: "front" }, { name: "back" }], sirens: [] });
  if (open) h.door("back", true);
  expect(h.request({ op: "mode.switch", body: { mode: AWAY_MODE } }, NIGHT)?.ok).toBe(true);
  const front = h.sensor("front");
  const back = h.sensor("back");
  expect(h.world.state.alarm.sensors.get(front)?.arm).toBe(ArmState.Armed);
  expect(h.world.state.alarm.sensors.get(back)?.arm).toBe(
    open ? ArmState.WaitsForCloseAfterArming : ArmState.Armed,
  );
  expect(h.request({ op: "disarm", body: { target: { sensor: front } } })?.ok).toBe(true);
  expect(currentMode(h.world.state)).toEqual({ mode: AWAY_MODE, modified: true });
  expect(h.request({ op: "disarm", body: { target: { sensor: back } } })?.ok).toBe(true);
  expect(currentMode(h.world.state)).toEqual(DISARMED);
});

test("two disarms due together set Disarmed when the second one runs", () => {
  const h = new Home({
    sensors: [
      { name: "front", arm: ArmState.Armed },
      { name: "back", arm: ArmState.Armed },
    ],
    sirens: [],
    layout: {},
    schedules: [
      { id: 1, action: ScheduleAction.Disarm, sensor: "front", enabled: true, at: 8 * 60 + 1 },
      { id: 2, action: ScheduleAction.Disarm, sensor: "back", enabled: true, at: 8 * 60 + 1 },
    ],
  });
  expect(currentMode(h.world.state)).toEqual({ mode: AWAY_MODE, modified: false });
  h.advance(60_000);
  expect(h.decisions("schedule_ran")).toHaveLength(2);
  expect(h.world.state.alarm.sensors.get(h.sensor("front"))?.arm).toBe(ArmState.Disarmed);
  expect(h.world.state.alarm.sensors.get(h.sensor("back"))?.arm).toBe(ArmState.Disarmed);
  expect(currentMode(h.world.state)).toEqual(DISARMED);
});

test("Disarmed after cancelling the countdown survives a restart", () => {
  const h = countingHome();
  expect(h.request({ op: "disarm", body: { target: "mine" } })?.ok).toBe(true);
  h.restart(1_000, true);
  expect(currentMode(h.world.state)).toEqual(DISARMED);
});
