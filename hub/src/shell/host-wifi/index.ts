/** Reads the current connection using the operating system's tools. */
import { err, ok } from "neverthrow";
import type { HostNetwork } from "../../core/model/events.ts";
import { runHostTool, type HostTool } from "../safe/host-wifi.ts";
import {
  type WindowsLink,
  windowsLinkState,
  windowsSystemTool,
} from "../safe/host-wifi-windows.ts";
import {
  macLink,
  macPorts,
  parseLinux,
  parseMac,
  parseWindows,
  parseWindowsPassword,
  type NetworkRead,
} from "./parsers.ts";

export { parseWindowsPassword, type Wifi } from "./parsers.ts";
export { runHostTool, type HostTool } from "../safe/host-wifi.ts";
export { windowsSystemTool } from "../safe/host-wifi-windows.ts";

const READ_TIMEOUT_MS = 5000;

interface HostNetworkTools {
  readonly run: HostTool;
  readonly windowsNetsh: () => string | undefined;
  readonly windowsLink: () => WindowsLink | undefined;
}

export type ReadHostNetwork = () => Promise<NetworkRead>;

/** Resolves netsh without searching any caller-controlled Windows paths. */
export function netshPath(): string | undefined {
  return windowsSystemTool("netsh.exe").unwrapOr(undefined);
}

type WindowsPasswordFailure = "noSavedPassword" | "readFailed";

/** Retrieves the clear key from one saved WLAN profile, with no tool output in errors. */
export async function windowsPassword(
  profile: string,
  adapter: string | undefined,
  run: HostTool = runHostTool,
  netsh = netshPath,
  timeoutMs?: number,
) {
  const exe = netsh();
  if (exe === undefined) return err<string, WindowsPasswordFailure>("readFailed");
  const result = await run(
    [
      exe,
      "wlan",
      "show",
      "profile",
      `name=${profile}`,
      ...(adapter === undefined ? [] : [`interface=${adapter}`]),
      "key=clear",
    ],
    timeoutMs,
  );
  if (result.isErr()) return err<string, WindowsPasswordFailure>("readFailed");
  const password = parseWindowsPassword(result.value);
  return password === undefined
    ? err<string, WindowsPasswordFailure>("noSavedPassword")
    : ok<string, WindowsPasswordFailure>(password);
}

const SYSTEM: HostNetworkTools = {
  run: runHostTool,
  windowsNetsh: netshPath,
  windowsLink: () => windowsLinkState().unwrapOr(undefined),
};

/** Runs the connection probe, returning a fixed diagnostic if the OS cannot answer. */
export async function readHostNetwork(
  platform = process.platform,
  tools = SYSTEM,
  timeoutMs = READ_TIMEOUT_MS,
): Promise<NetworkRead> {
  /** Applies the same time limit to every network-status command. */
  const run = (argv: string[]) => tools.run(argv, timeoutMs);
  const failed: NetworkRead = { kind: "unknown", why: "the computer's network could not be read" };
  switch (platform) {
    case "win32": {
      const exe = tools.windowsNetsh();
      if (exe === undefined) return failed;
      const result = await run([exe, "wlan", "show", "interfaces"]);
      const parsed = result.isOk() ? parseWindows(result.value) : failed;
      if (parsed.kind === "wifi") return parsed;
      const link = tools.windowsLink();
      if (link === "wifi" && parsed.kind === "none") return failed;
      if (link === "cable") return { kind: "cable" };
      return parsed.kind === "none" && link === undefined ? failed : parsed;
    }
    case "linux": {
      const [wifi, devices] = await Promise.all([
        run([
          "/usr/bin/nmcli",
          "-t",
          "-f",
          "active,ssid,chan,security,freq",
          "dev",
          "wifi",
          "list",
          "--rescan",
          "no",
        ]),
        run(["/usr/bin/nmcli", "-t", "-f", "type,state", "dev", "status"]),
      ]);
      if (wifi.isErr() || devices.isErr()) return failed;
      return parseLinux(wifi.value, devices.value);
    }
    case "darwin": {
      const ports = await run(["/usr/sbin/networksetup", "-listallhardwareports"]);
      if (ports.isErr()) return failed;
      const { wifi, wired } = macPorts(ports.value);
      if (wifi === undefined && wired.length === 0) return failed;
      /** Checks the link state of one macOS hardware port. */
      const link = async (device: string) => {
        const status = await run(["/sbin/ifconfig", device]);
        return status.isOk() ? macLink(status.value) : undefined;
      };
      const [wireless, wifiLink] =
        wifi === undefined
          ? ["", "inactive" as const]
          : await Promise.all([
              Promise.resolve(run(["/usr/sbin/ipconfig", "getsummary", wifi])).then((result) =>
                result.unwrapOr(""),
              ),
              link(wifi),
            ]);
      const parsed = parseMac(wireless, wifiLink, []);
      if (parsed.kind !== "none") return parsed;
      return parseMac(wireless, wifiLink, await Promise.all(wired.map(link)));
    }
    default:
      return { kind: "unknown", why: "this operating system does not report its network" };
  }
}

/** Compares observations without decoding or exposing the private name. */
export function sameHostNetwork(a: HostNetwork | undefined, b: HostNetwork): boolean {
  if (a?.kind !== b.kind) return false;
  if (a.kind !== "wifi" || b.kind !== "wifi") return true;
  return (
    a.band === b.band &&
    a.security === b.security &&
    a.name.length === b.name.length &&
    a.name.every((byte, i) => byte === b.name[i])
  );
}
