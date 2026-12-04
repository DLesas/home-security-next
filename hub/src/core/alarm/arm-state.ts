/**
 * Changing one sensor's arming state (hub-design.md section 8, "Arming and the countdown"). Every
 * change goes out as `armedChanged`. The sensors module updates `sensor_config`, bumping the
 * version when a carried setting changes, before the CLI is answered (section 5). For a door
 * report it reads the new arming from the alarm's view before building that packet's reply.
 *
 * SPEC-QUESTION: `sensor_config` is one row holding the arming and the sensors module's settings
 * and version, and every write is a full row (section 2). The alarm runs before sensors, so it
 * cannot write the row with the bumped version. The sensors module owns the write.
 */
import type { DeviceId, Seq } from "../model/ids.ts";
import { ArmState } from "../model/rows.ts";
import type { Changed } from "./out.ts";
import type { AlarmSlice, SensorArming } from "./state.ts";

/** `sensor` in `arm`; arming from disarmed records when (section 8: "every armed sensor records when it was armed"). */
export function setArm(
  slice: AlarmSlice,
  sensor: DeviceId,
  arming: SensorArming,
  arm: ArmState,
  cause: Seq | undefined,
  at: SensorArming["armedMono"],
): Changed {
  const disarmed = arm === ArmState.Disarmed;
  const fromDisarmed = arming.arm === ArmState.Disarmed;
  const next: SensorArming = {
    ...arming,
    arm,
    armedBoot: disarmed ? null : fromDisarmed ? slice.boot : arming.armedBoot,
    armedMono: disarmed ? null : fromDisarmed ? at : arming.armedMono,
  };
  return {
    slice: { ...slice, sensors: new Map(slice.sensors).set(sensor, next) },
    out: [{ kind: "armedChanged", sensor, arm, cause }],
  };
}
