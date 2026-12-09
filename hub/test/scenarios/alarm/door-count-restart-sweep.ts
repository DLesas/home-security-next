/**
 * The door-count sweep (hub-design.md section 7, "Hub restart"; D114, D148): one sensor's cycle
 * on the whole hub, with the hub stopped once at a chosen moment for a chosen time, and what the
 * hub recorded about the sensor's door against what really happened.
 *
 * The cycle, from `CYCLE_START` (true time): the sensor starts again (it lost its power, it was
 * reset, or it carries on); the hub answers its Started, and the sensor's early heartbeat follows
 * about 120 s later; the door opens at +200 s and closes at +230 s; heartbeats then follow every
 * 3 minutes. Before the cycle the door opened and closed twice, so the hub holds a count of 4.
 *
 * What really happened is worked out from the timeline alone, never from the hub: a door report
 * is heard when one of its tries (at once, then about 2, 5 and 10 s after the change, then every
 * 60 s for 10 minutes, each up to half its gap late; protocol.md §7) surely falls while the hub is
 * up, before the next change replaces it; it is lost when every try surely falls while the hub is
 * down. A case where neither is sure has no truth, and fails. The hub should then record
 * `door_changes_missed` with the number of changes whose report it never heard, and
 * `door_state_unexpected` when the door is not as the last report it heard said. Nothing else.
 */
import { err, ok, Result } from "neverthrow";
import { mono } from "../../../src/core/model/time.ts";
import type { SensorRestart } from "../../world/scripted-sensor.ts";
import { Home, MINUTE, SECOND } from "../../world/home.ts";

/** How the sensor starts at the cycle's start: lost power, reset, or no start at all. */
export type SensorStart = SensorRestart | "none";
/** How the hub stops: cleanly (SIGTERM) or by losing power. */
export type HubStop = "clean" | "cut";

/** When the cycle starts, true time: after a warm-up with four door changes. */
export const CYCLE_START = 10 * MINUTE;
const OPENS_AT = CYCLE_START + 200 * SECOND;
const CLOSES_AT = CYCLE_START + 230 * SECOND;
/** When the run ends: every retry over and several heartbeats after the longest stop. */
const CYCLE_END = CYCLE_START + 30 * MINUTE;

/**
 * The tries of a report after its change (§7), as windows in seconds: at once; about 2, 5 and
 * 10 s; then every 60 s to 550 s; each up to half the gap before it late.
 */
const TRY_WINDOWS_S: readonly (readonly [number, number])[] = [
  [0, 0],
  [2, 3],
  [5, 6.5],
  [10, 12.5],
  ...Array.from({ length: 9 }, (_, i): readonly [number, number] => [70 + 60 * i, 100 + 60 * i]),
];

/** The moments the hub stops at, relative to the cycle's start: just before or after each step. */
export const STOP_MOMENTS = {
  beforeStarted: -1 * SECOND,
  afterStarted: 10 * SECOND,
  afterFirstStatus: 125 * SECOND,
  beforeOpen: 199 * SECOND,
  beforeClose: 229 * SECOND,
  afterClose: 240 * SECOND,
} as const;
export type StopMoment = keyof typeof STOP_MOMENTS;

/** How long the hub stays down: 2 s, or four heartbeat periods (12 minutes). */
export const DOWN_TIMES = { short: 2 * SECOND, long: 12 * MINUTE } as const;
export type DownTime = keyof typeof DOWN_TIMES;

export interface SweepCase {
  readonly start: SensorStart;
  readonly moment: StopMoment;
  readonly down: DownTime;
  readonly stop: HubStop;
}

/** What the hub recorded about the door in the cycle, or should have. */
export interface DoorOutcome {
  /** The `door_changes_missed` values, in order. */
  readonly missed: readonly number[];
  readonly stateUnexpected: number;
}

/**
 * Whether the report of a change at `at`, replaced by the next change at `until`, reaches the
 * hub; an error when the timeline cannot say.
 */
function heard(
  at: number,
  until: number,
  downFrom: number,
  downUntil: number,
): Result<boolean, string> {
  const tries = TRY_WINDOWS_S.map(([from, to]) => [at + from * SECOND, at + to * SECOND] as const);
  const before = tries.filter(([from]) => from < until);
  const surelyHeard = before.some(([from, to]) => to < downFrom || from >= downUntil);
  const surelyLost = before.every(([from, to]) => from >= downFrom && to < downUntil);
  return surelyHeard === surelyLost
    ? err(`whether the report of the change at ${at} µs is heard is unsure`)
    : ok(surelyHeard);
}

/** What really happened: worked out from the timeline, not from the hub. */
export function truth(c: SweepCase): Result<DoorOutcome, string> {
  const downFrom = CYCLE_START + STOP_MOMENTS[c.moment];
  const downUntil = downFrom + DOWN_TIMES[c.down];
  return Result.combine([
    heard(OPENS_AT, CLOSES_AT, downFrom, downUntil),
    heard(CLOSES_AT, Number.POSITIVE_INFINITY, downFrom, downUntil),
  ]).map(([openHeard, closeHeard]) => {
    const lost = (openHeard ? 0 : 1) + (closeHeard ? 0 : 1);
    // The last report heard says open only when the opening was heard and the closing lost.
    return {
      missed: lost === 0 ? [] : [lost],
      stateUnexpected: openHeard && !closeHeard ? 1 : 0,
    };
  });
}

/**
 * The runs whose truth the hub cannot know by design (hub-design.md section 7): the sensor lost
 * its power, and the hub was down from before the first status that could set the count until
 * after the door moved. That status then sets the count, changes included, so nothing is
 * recorded. Only a rule that the count starts again from 0 at a cold start would find them.
 */
export function beyondTheDesign(c: SweepCase): boolean {
  return (
    c.start === "powerLoss" &&
    c.down === "long" &&
    (c.moment === "beforeStarted" || c.moment === "afterStarted")
  );
}

/** What the hub should record: the truth, or nothing where the design cannot know it. */
export function expected(c: SweepCase): Result<DoorOutcome, string> {
  return beyondTheDesign(c) ? ok({ missed: [], stateUnexpected: 0 }) : truth(c);
}

/** The door changes of the run: two in the warm-up, then the cycle's. */
const DOOR_SCRIPT: readonly (readonly [number, boolean])[] = [
  [2 * MINUTE, true],
  [2.5 * MINUTE, false],
  [5 * MINUTE, true],
  [5.5 * MINUTE, false],
  [OPENS_AT, true],
  [CLOSES_AT, false],
];

type Decisions = readonly Extract<Home["records"][number], { kind: "decision" }>["row"][];

/** The door warnings among `records`. */
function doorWarnings(records: Home["records"]): { missed: Decisions; unexpected: Decisions } {
  const decisions: Decisions = records.flatMap((r) => (r.kind === "decision" ? [r.row] : []));
  return {
    missed: decisions.filter((row) => row.kind === "door_changes_missed"),
    unexpected: decisions.filter((row) => row.kind === "door_state_unexpected"),
  };
}

/** The cycle on `home`: the hub stopped at the case's moment for its time, then to the end. */
function runOn(home: Home, c: SweepCase): Result<DoorOutcome, string> {
  const sensor = home.sensors[0]?.sensor;
  if (sensor === undefined) return err("the home has no sensor");
  for (const [at, open] of DOOR_SCRIPT) sensor.door(mono(at), open);
  if (c.start !== "none") sensor.restart(mono(CYCLE_START), c.start);
  const warm = home.advanceTo(CYCLE_START - 5 * SECOND);
  if (warm.isErr()) return err(warm.error.message);
  const before = home.records.length;
  const warmed = doorWarnings(home.records);
  if (warmed.missed.length + warmed.unexpected.length > 0) return err("a warning in the warm-up");
  return home
    .advanceTo(CYCLE_START + STOP_MOMENTS[c.moment])
    .andThen(() => home.restart(c.stop, DOWN_TIMES[c.down]))
    .andThen(() => home.advanceTo(CYCLE_END))
    .mapErr((stalled) => stalled.message)
    .map(() => {
      const cycle = doorWarnings(home.records.slice(before));
      return {
        missed: cycle.missed.map((row) => row.value ?? 0),
        stateUnexpected: cycle.unexpected.length,
      };
    });
}

/** One run of the sweep on a fresh home with one sensor and one gateway: what the hub recorded. */
export async function runCase(c: SweepCase, seed = 7): Promise<Result<DoorOutcome, string>> {
  const home = await Home.create({ name: "sweep", sensors: 1, sirens: 0, gateways: 1, seed });
  const outcome = runOn(home, c);
  home.close();
  return outcome;
}

/** Every case of the sweep: sensor start × stop moment × time down × how the hub stops. */
export const ALL_CASES: readonly SweepCase[] = (["clean", "cut"] as const).flatMap((stop) =>
  (["powerLoss", "reset", "none"] as const).flatMap((start) =>
    (Object.keys(STOP_MOMENTS) as StopMoment[]).flatMap((moment) =>
      (Object.keys(DOWN_TIMES) as DownTime[]).map((down) => ({ start, moment, down, stop })),
    ),
  ),
);

/** A case as one line: `cut powerLoss afterStarted short`. */
export function caseName(c: SweepCase): string {
  return `${c.stop} ${c.start} ${c.moment} ${c.down}`;
}
