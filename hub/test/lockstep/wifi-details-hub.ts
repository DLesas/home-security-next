/** The production lockstep hub with a test entry point for the existing CLI Wi-Fi command. */
import { hubUmask, parseMainArgs } from "../../src/shell/main.ts";
import { LockstepHub } from "../../src/shell/lockstep/hub.ts";
import { runLockstep } from "../../src/shell/lockstep/wire.ts";

const options = parseMainArgs([...process.argv.slice(2), "--no-usb-watch"], process.env);
if (typeof options === "string" || options.lockstep === undefined) process.exit(2);
hubUmask();

const handle = Reflect.get<LockstepHub, "handle">(LockstepHub.prototype, "handle");
/** Maps the harness's hub.info operation to a normal Wi-Fi change for these cases. */
LockstepHub.prototype.handle = function wifiCommand(message) {
  if (
    message.type === "control" &&
    message.request.command.kind === "op" &&
    message.request.command.op === "hub.info"
  ) {
    return handle.call(this, {
      ...message,
      request: {
        ...message.request,
        command: { kind: "siteWifi", name: "test-network", password: "test-password-1" },
      },
    });
  }
  return handle.call(this, message);
};
process.exit(
  await runLockstep({
    socketPath: options.lockstep,
    dataDir: options.dataDir,
    say: (message) => {
      console.error(message);
    },
  }),
);
