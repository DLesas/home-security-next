/** The normal lockstep hub, with a final check of this test run's private store. */
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { DeviceState } from "../../src/core/model/rows.ts";
import { Role } from "@hsn/protocol";
import { hubUmask, parseMainArgs } from "../../src/shell/main.ts";
import { LockstepHub } from "../../src/shell/lockstep/hub.ts";
import { runLockstep } from "../../src/shell/lockstep/wire.ts";
import { DATABASE_FILE } from "../../src/shell/storage/store.ts";

const options = parseMainArgs([...process.argv.slice(2), "--no-usb-watch"], process.env);
if (typeof options === "string" || options.lockstep === undefined) process.exit(2);
hubUmask();

// The C++ controller exposes app operations but not arbitrary CLI commands. In this isolated
// run a hub.info request asks the real hub to run the ordinary device-remove command instead.
const handle = Reflect.get<LockstepHub, "handle">(LockstepHub.prototype, "handle");
LockstepHub.prototype.handle = function removalCommand(message) {
  if (
    message.type === "control" &&
    message.request.command.kind === "op" &&
    message.request.command.op === "hub.info"
  ) {
    return handle.call(this, {
      ...message,
      request: { ...message.request, command: { kind: "deviceRemove", name: "front" } },
    });
  }
  return handle.call(this, message);
};
const code = await runLockstep({
  socketPath: options.lockstep,
  dataDir: options.dataDir,
  say: (message) => {
    console.error(message);
  },
});
if (code !== 0) process.exit(code);

// The hub is stopped. Count rows without reading or serializing key bytes.
const db = new Database(join(options.dataDir, DATABASE_FILE), { readonly: true });
const counts = db
  .query<{ retiredSensors: number; retiredSensorsWithKey: number }, [number, number]>(
    `SELECT count(*) AS retiredSensors, count(k.device_id) AS retiredSensorsWithKey
      FROM devices d LEFT JOIN device_keys k ON d.id = k.device_id
      WHERE d.state = ? AND d.role = ?`,
  )
  .get(DeviceState.Removed, Role.Sensor);
db.close(true);
const path = join(options.dataDir, "lockstep-stats.json");
const stats: unknown = await Bun.file(path).json();
if (stats === null || typeof stats !== "object" || counts === null) process.exit(1);
await Bun.write(path, JSON.stringify({ ...stats, ...counts }));
