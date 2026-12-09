/**
 * The layout module's handler (m2-design.md section 2, module 7; section 7, "Modes, groups and
 * arming"; section 11, "Step 1's questions, settled"; D50, D74, D90, D95, D117).
 *
 * - **Boot**: the groups, modes and `mode_state` as stored. Migration 2 made the two fixed modes
 *   and gave an existing site its mode from its sensors' states (section 4); a database without
 *   those rows (a test's) gets the same, in memory.
 * - **Arming requests** (`mode.switch`, `arm`, `disarm`, from control, app or schedules) are
 *   resolved to sensors (`resolve.ts`) and sent to the alarm module as `armSensors` or
 *   `disarmSensors`, which arms, disarms and answers whoever asked. Layout reads the alarm's
 *   plan before it acts: only a switch the alarm will make is recorded
 *   (`mode_switched`, before the per-sensor `armed` and `disarmed`, section 1) and sets the
 *   current mode, clearing `mode_modified` (a schedule's that held sensors back sets it, D117);
 *   every other arming action the alarm takes is recorded as `arming_changed`, its notice's
 *   summary. If it changes a sensor, the mode becomes Disarmed when none stay armed or waiting;
 *   otherwise `mode_modified` is set. A refusal records and changes nothing here.
 * - **M1a's `hsn arm <sensor>…` and `hsn disarm <sensor>…`** go to the alarm as built; layout
 *   updates the mode and records `arming_changed` as for any arming of a sensor.
 * - **A removed device** leaves its groups: a sensor their members, a siren their lists, and a
 *   list left empty returns its group to every siren (section 7). A device reset by its owner
 *   stays in them until it is added again or removed.
 * - **D144** (`gone.ts`): a removal or reset that leaves groups which chose sirens with none of
 *   their own in use is recorded, `group_sirens_gone`, once per occurrence as it arises, a history
 *   record only (nobody is notified); a start rebuilds what it knows and records nothing.
 * - **Making, changing and deleting groups and modes** (`config.ts`).
 * - A sensor added while a mode is current starts disarmed (section 12, Q8): the alarm adds it
 *   disarmed and nothing here changes; Away, which is every sensor, arms it at its next switch.
 */
import { ok } from "neverthrow";
import {
  actorText,
  alarmSensors,
  armingAskOf,
  armedForUser,
  armingPlan,
  armRequestAsk,
  disarmingPlan,
} from "../alarm/view.ts";
import type { DurableSnapshot } from "../model/events.ts";
import type { Context, Handler } from "../model/handler.ts";
import {
  AWAY_MODE,
  type ClientId,
  type DeviceId,
  deviceId,
  DISARMED_MODE,
  type GroupId,
  type ModeId,
  type Seq,
} from "../model/ids.ts";
import type { Internal } from "../model/messages.ts";
import type { HubState } from "../model/state.ts";
import { deviceById } from "../registry/view.ts";
import { ArmState, DeviceState, type ModeStateRow } from "../model/rows.ts";
import { notBuiltAnswer } from "../util/not-built.ts";
import { actorDetail, decision } from "../util/records.ts";
import { isConfigOp, onConfig } from "./config.ts";
import {
  answered,
  type Changed,
  type Changing,
  type Message,
  type Out,
  unchanged,
  writeNow,
} from "./out.ts";
import {
  clientOfActorText,
  emptiedBy,
  type GoneCause,
  NOBODY_ASKED,
  settleSirens,
  sirensAtStart,
} from "./gone.ts";
import { isArmingOp, resolve } from "./resolve.ts";
import { FIXED_MODES, type Group, type LayoutSlice, type Mode } from "./state.ts";

function modeStateRow(slice: LayoutSlice): ModeStateRow {
  return { currentModeId: slice.current, modeModified: slice.modified };
}

/**
 * `mode_state` as migration 2 inserts it from the sensors' states (section 4): Disarmed when no
 * sensor is armed (a site with no sensor too), Away when every one is, otherwise no mode, changed.
 * A sensor waiting for its door counts as armed; a removed one not at all.
 */
export function migrationModeState(snapshot: DurableSnapshot): ModeStateRow {
  const live = new Set(
    snapshot.devices.filter((d) => d.state !== DeviceState.Removed).map((d) => d.id),
  );
  const arms = snapshot.sensorConfig.filter((c) => live.has(c.deviceId)).map((c) => c.arm);
  const armed = arms.filter((arm) => arm !== ArmState.Disarmed).length;
  if (armed === 0) return { currentModeId: DISARMED_MODE, modeModified: false };
  if (armed === arms.length) return { currentModeId: AWAY_MODE, modeModified: false };
  return { currentModeId: null, modeModified: true };
}

/** The slice from what is stored (section 4), the fixed modes always among the modes (D90). */
export function loadLayout(snapshot: DurableSnapshot): LayoutSlice {
  const { m2 } = snapshot;
  const members = new Map<GroupId, DeviceId[]>();
  for (const row of m2.groupMembers) {
    members.set(row.groupId, [...(members.get(row.groupId) ?? []), row.sensorId]);
  }
  const sirens = new Map<GroupId, DeviceId[]>();
  for (const row of m2.groupSirens) {
    sirens.set(row.groupId, [...(sirens.get(row.groupId) ?? []), row.sirenId]);
  }
  const modeGroups = new Map<ModeId, GroupId[]>();
  for (const row of m2.modeGroups) {
    modeGroups.set(row.modeId, [...(modeGroups.get(row.modeId) ?? []), row.groupId]);
  }
  const groups = new Map(
    m2.groups.map((row): [GroupId, Group] => [
      row.id,
      {
        id: row.id,
        name: row.name,
        allSirens: row.allSirens,
        sensors: members.get(row.id) ?? [],
        sirens: sirens.get(row.id) ?? [],
        revision: row.revision,
      },
    ]),
  );
  const stored = m2.modes.map((row): [ModeId, Mode] => [
    row.id,
    { ...row, groups: modeGroups.get(row.id) ?? [] },
  ]);
  const fixed = FIXED_MODES.filter((mode) => !stored.some(([, m]) => m.fixed === mode.fixed));
  const state = m2.modeState ?? migrationModeState(snapshot);
  return {
    timers: [],
    groups,
    modes: new Map([...fixed.map((mode): [ModeId, Mode] => [mode.id, mode]), ...stored]),
    current: state.currentModeId,
    modified: state.modeModified,
    queuedArming: new Map(),
    sirensGone: new Set(),
  };
}

/** Saves the mode if this arming action changes it or its modified flag. */
function modeAfterArming(
  slice: LayoutSlice,
  view: HubState,
  arm: boolean,
  sensors: readonly DeviceId[],
): Changed {
  if (sensors.length === 0) return { slice, out: [] };
  const disarmed = arm ? undefined : new Set(sensors);
  const modified =
    disarmed === undefined ||
    alarmSensors(view).some((sensor) => !disarmed.has(sensor) && armedForUser(view, sensor));
  const current = modified ? slice.current : DISARMED_MODE;
  if (current === slice.current && modified === slice.modified) return { slice, out: [] };
  const next: LayoutSlice = { ...slice, current, modified };
  return {
    slice: next,
    out: [writeNow({ table: "mode_state", op: "upsert", row: modeStateRow(next) })],
  };
}

/**
 * An arming action that is not a switch (a group, a sensor, `mine`, `hsn arm <sensor>…`),
 * recorded before the alarm's per-sensor decisions as `arming_changed`, its notice's summary
 * (section 7): value 1 an arm, 0 a disarm; the sensor when it named one; in its detail the
 * sensors it changes, each a device number as u32 LE (`sensorList`), which `notify` reads for the
 * notice's recipients. The actor is the per-sensor decisions' and the cause's (AL8). When a
 * sensor changes, this also updates the mode state.
 */
function armingChanged(
  slice: LayoutSlice,
  ctx: Context,
  fields: {
    readonly arm: boolean;
    readonly sensor: DeviceId | undefined;
    readonly record: Seq;
    /** The sensors the action changes, in the alarm's order of acting. */
    readonly changed: readonly DeviceId[];
  },
): Changing {
  return decision(ctx, "routine", {
    kind: "arming_changed",
    device: fields.sensor,
    cause: fields.record,
    value: fields.arm ? 1 : 0,
    detail: sensorList(fields.changed),
  }).map(({ message }) => {
    const changed = modeAfterArming(slice, ctx.view, fields.arm, fields.changed);
    return {
      slice: changed.slice,
      out: [message, ...changed.out],
    };
  });
}

/** Device numbers as a decision's detail, u32 LE each (HD 6, as `gateway_offline`'s). */
export function sensorList(sensors: readonly DeviceId[]): Uint8Array {
  const bytes = new Uint8Array(sensors.length * 4);
  const view = new DataView(bytes.buffer);
  sensors.forEach((sensor, i) => {
    view.setUint32(i * 4, sensor, true);
  });
  return bytes;
}

/** The sensor an arming operation named, when it named one. */
function namedSensor(op: Message<"opRequest">["op"]): DeviceId | undefined {
  if (op.op !== "arm" && op.op !== "disarm") return undefined;
  const target = op.body.target;
  return typeof target === "object" && "sensor" in target ? deviceId(target.sensor) : undefined;
}

/** A mode switch, an arm or a disarm, resolved and sent to the alarm (section 7). */
function onArmingOp(slice: LayoutSlice, ctx: Context, message: Message<"opRequest">): Changing {
  const { op, actor, answerTo, record } = message;
  if (!isArmingOp(op)) return unchanged(slice);
  const resolved = resolve(ctx.view, slice, op, actor);
  if (resolved.kind === "notFound") {
    return ok({
      slice,
      out: answered(answerTo, {
        ok: false,
        error: { code: "notFound", detail: { what: resolved.what, id: resolved.id } },
      }),
    });
  }
  const fields = { sensors: resolved.sensors, actor, answerTo, record };
  const request: Message<"armSensors"> | Message<"disarmSensors"> =
    resolved.kind === "disarm"
      ? { ...fields, kind: "disarmSensors" }
      : { ...fields, kind: "armSensors", mode: resolved.mode?.id, confirm: resolved.confirm };
  const sensor = namedSensor(op);
  if (actor.kind !== "schedule" && slice.queuedArming.size === 0) {
    return recordArming(slice, ctx, request, sensor).map((changed) => ({
      slice: changed.slice,
      out: [...changed.out, request],
    }));
  }
  // Schedules can queue several requests in one step. Let earlier requests reach the alarm
  // before recording each of these so it sees the arming state those requests left behind.
  return ok({
    slice: { ...slice, queuedArming: new Map(slice.queuedArming).set(record, sensor) },
    out: [request],
  });
}

/** Records a resolved request and updates the mode from the alarm's plan. */
function recordArming(
  slice: LayoutSlice,
  ctx: Context,
  message: Message<"armSensors"> | Message<"disarmSensors">,
  sensor: DeviceId | undefined,
): Changing {
  const { actor, record, sensors } = message;
  const fields = { sensor, record };
  if (message.kind === "disarmSensors") {
    const plan = disarmingPlan(ctx.view, sensors, actor.kind === "schedule");
    if (plan.unknown.length > 0) return unchanged(slice);
    return armingChanged(slice, ctx, { ...fields, arm: false, changed: plan.toDisarm });
  }

  const plan = armingPlan(ctx.view, armingAskOf(message));
  if (plan.kind !== "go") return unchanged(slice);
  const mode = message.mode;
  if (mode === undefined) {
    return armingChanged(slice, ctx, { ...fields, arm: true, changed: plan.toArm });
  }

  // The switch sets the current mode and clears `mode_modified`, unless a schedule held sensors
  // back (D117). Write the row now even when no sensor changes (section 11).
  const next: LayoutSlice = { ...slice, current: mode, modified: plan.heldBack.length > 0 };
  const same = next.current === slice.current && next.modified === slice.modified;
  return decision(ctx, "now", {
    kind: "mode_switched",
    device: undefined,
    cause: record,
    value: mode,
    detail: actorDetail(actorText(actor)),
  }).map(({ message: switched }) => ({
    slice: same ? slice : next,
    out: [
      switched,
      ...(same ? [] : [writeNow({ table: "mode_state", op: "upsert", row: modeStateRow(next) })]),
    ],
  }));
}

/** Records a deferred request immediately before the alarm acts on it. */
function onQueuedArming(
  slice: LayoutSlice,
  ctx: Context,
  message: Message<"armSensors"> | Message<"disarmSensors">,
): Changing {
  const { record } = message;
  if (!slice.queuedArming.has(record)) return unchanged(slice);
  const sensor = slice.queuedArming.get(record);
  const queuedArming = new Map(slice.queuedArming);
  queuedArming.delete(record);
  return recordArming({ ...slice, queuedArming }, ctx, message, sensor);
}

/**
 * M1a's `hsn arm <sensor>…` and `hsn disarm <sensor>…`, which go to the alarm as built (AL1):
 * one the alarm will take is recorded here as `arming_changed`, `hsn`'s through layout (section
 * 11, "Step 1's questions, settled"), and one that changes a sensor updates the mode state.
 */
function onM1Request(
  slice: LayoutSlice,
  ctx: Context,
  message: Message<"armRequest"> | Message<"disarmRequest">,
): Changing {
  const sensors = message.sensors === "all" ? alarmSensors(ctx.view) : message.sensors;
  const single = sensors.length === 1 ? sensors[0] : undefined;
  const fields = { sensor: single, record: message.record };
  if (message.kind === "disarmRequest") {
    const plan = disarmingPlan(ctx.view, sensors, false);
    if (plan.unknown.length > 0) return unchanged(slice);
    return armingChanged(slice, ctx, { ...fields, arm: false, changed: plan.toDisarm });
  }
  const plan = armingPlan(ctx.view, armRequestAsk(sensors, message.continueOpen));
  if (plan.kind !== "go") return unchanged(slice);
  return armingChanged(slice, ctx, { ...fields, arm: true, changed: plan.toArm });
}

/**
 * A removed device leaves its groups (section 7): a sensor their members, a siren their lists; a
 * list left empty returns its group to every siren ‡, so no group can silently sound nothing.
 * Each group changed takes a new revision, written now with its rows.
 */
/**
 * A device gone from the alarm (`deviceRemoved`): removed by a person, its Provision refused, or
 * reset by its owner. A device its owner reset, or one left behind by a forced move being added
 * again, keeps its groups (hub-design.md section 9, from M3: "keeps its row (number, name,
 * groups, permissions, history)"), since the registry keeps its row for it to be added again.
 * While it is not working it changes nothing: arming takes a group's members only among the
 * sensors the alarm knows (`resolve.ts`), and a group's sirens only those still named
 * (`view.ts`'s `triggerSirens`). Removed for good (a person's `device.remove`, of a reset device
 * too) it leaves every group, as before.
 */
function onDeviceRemoved(slice: LayoutSlice, view: HubState, device: DeviceId): Changing {
  const state = deviceById(view, device)?.state;
  if (state === DeviceState.ResetByOwner || state === DeviceState.LeftBehind)
    return unchanged(slice);
  const touched = [...slice.groups.values()].filter(
    (g) => g.sensors.includes(device) || g.sirens.includes(device),
  );
  if (touched.length === 0) return unchanged(slice);
  const groups = new Map(slice.groups);
  const out: Out[number][] = [];
  for (const group of touched) {
    const sirens = group.sirens.filter((s) => s !== device);
    const next: Group = {
      ...group,
      sensors: group.sensors.filter((s) => s !== device),
      sirens,
      allSirens: group.allSirens || sirens.length === 0,
      revision: group.revision + 1,
    };
    groups.set(group.id, next);
    if (group.sensors.includes(device)) {
      out.push(
        writeNow({
          table: "group_members",
          op: "delete",
          key: { groupId: group.id, sensorId: device },
        }),
      );
    }
    if (group.sirens.includes(device)) {
      out.push(
        writeNow({
          table: "group_sirens",
          op: "delete",
          key: { groupId: group.id, sirenId: device },
        }),
      );
    }
    out.push(
      writeNow({
        table: "groups",
        op: "upsert",
        row: { id: next.id, name: next.name, allSirens: next.allSirens, revision: next.revision },
      }),
    );
  }
  return ok({ slice: { ...slice, groups }, out });
}

/**
 * A device removed or reset, and then D144's record (`gone.ts`): the groups it left with none of
 * their own sirens in use, and those its removal turned to every siren.
 */
function onDeviceGone(slice: LayoutSlice, ctx: Context, cause: GoneCause & { siren: DeviceId }) {
  return onDeviceRemoved(slice, ctx.view, cause.siren).andThen((changed) =>
    settleSirens(changed.slice, ctx, cause, emptiedBy(slice, changed.slice)).map((settled) => ({
      slice: settled.slice,
      out: [...changed.out, ...settled.out],
    })),
  );
}

/**
 * `device.remove` (the app's or `hsn`'s): the registry, before this module, has retired the
 * device already, so its groups are left here, with the request's actor for D144's record; the
 * `deviceRemoved` that follows finds nothing more to change.
 */
function onRemoveRequest(
  slice: LayoutSlice,
  ctx: Context,
  message: Message<"deviceRemoveRequest">,
) {
  const state = deviceById(ctx.view, message.device)?.state;
  const retired = state === DeviceState.Removing || state === DeviceState.Removed;
  const listed = [...slice.groups.values()].some(
    (g) => g.sensors.includes(message.device) || g.sirens.includes(message.device),
  );
  if (!retired || !listed) return unchanged(slice);
  return onDeviceGone(slice, ctx, {
    siren: message.device,
    client: clientOfActorText(message.actor),
    record: message.record,
  });
}

/** The client of an operation's actor: a person's or the console's; null for `hsn` or a schedule. */
function clientOfActor(actor: Message<"opRequest">["actor"]): ClientId | null {
  return actor.kind === "person" || actor.kind === "console" ? actor.client : null;
}

function route(slice: LayoutSlice, message: Internal, ctx: Context): Changing {
  switch (message.kind) {
    case "boot":
      return unchanged(sirensAtStart(loadLayout(message.snapshot), ctx.view));
    case "opRequest":
      if (message.owner !== "layout") return unchanged(slice);
      if (isArmingOp(message.op)) return onArmingOp(slice, ctx, message);
      if (isConfigOp(message.op)) {
        const cause = {
          siren: undefined,
          client: clientOfActor(message.actor),
          record: message.record,
        };
        return onConfig(slice, ctx.view, message, message.op).andThen((changed) =>
          settleSirens(changed.slice, ctx, cause, []).map((settled) => ({
            slice: settled.slice,
            out: [...changed.out, ...settled.out],
          })),
        );
      }
      return ok({ slice, out: [notBuiltAnswer(message)] });
    case "armSensors":
    case "disarmSensors":
      return onQueuedArming(slice, ctx, message);
    case "armRequest":
    case "disarmRequest":
      return onM1Request(slice, ctx, message);
    case "deviceRemoveRequest":
      return onRemoveRequest(slice, ctx, message);
    case "deviceRemoved":
      return onDeviceGone(slice, ctx, { siren: message.device, client: null, record: undefined });
    case "deviceAdded":
    case "provisionAnswered":
      // A siren added again: its groups have one of their own again (no record of the ending).
      return settleSirens(slice, ctx, { ...NOBODY_ASKED, siren: message.device }, []);
    default:
      return unchanged(slice);
  }
}

export const handleLayout: Handler<"layout"> = route;
