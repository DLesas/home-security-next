/** The interactive part of taking Wi-Fi details from the computer. */
import { err, ok, type Result } from "neverthrow";
import type { ParsedControlCommand } from "../src/control-protocol/index.ts";
import {
  netshPath,
  readHostNetwork,
  type ReadHostNetwork,
  parseWindowsPassword,
  type Wifi,
  runHostTool,
  type HostTool,
} from "../src/shell/host-wifi/index.ts";
import { ExitCode } from "./exit-codes.ts";
import { printable } from "./format.ts";

export const ELEVATED_WIFI_ARGUMENT = "--hsn-confirmed-host-wifi";

/** Binds a UAC continuation to the name approved before the prompt without passing the name. */
export function hostWifiFingerprint(network: Wifi): string {
  return Bun.CryptoHasher.hash("sha256", network.name, "hex");
}

export type SiteWifiCommand = Extract<ParsedControlCommand, { kind: "siteWifi" }>;

export interface HostWifiIo {
  readonly platform?: NodeJS.Platform;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** Reads an answer to the terminal prompt. */
  readonly ask: (question: string) => Promise<string>;
  readonly readHostNetwork?: ReadHostNetwork;
  readonly hostTool?: HostTool;
}

/** Shows the network's name only in the local prompt and checks the owner's answer. */
export async function confirmHostWifi(
  io: HostWifiIo,
  yes: boolean,
  confirmed?: string,
): Promise<Result<Wifi, ExitCode>> {
  const network = await (io.readHostNetwork ?? (() => readHostNetwork(io.platform)))();
  if (network.kind !== "wifi" || network.security === "enterprise") {
    const why =
      network.kind === "cable"
        ? "This computer is on a cable"
        : network.kind === "none"
          ? "This computer is off the network"
          : network.kind === "unknown"
            ? "This computer's Wi-Fi network could not be read"
            : "The boards cannot join this computer's enterprise Wi-Fi network";
    io.err(`${why}, so use --name and --password to type the details.`);
    return err(ExitCode.Refused);
  }
  if (confirmed !== undefined) {
    if (hostWifiFingerprint(network) === confirmed) return ok(network);
    io.err("The Wi-Fi network changed after it was confirmed.");
    return err(ExitCode.Refused);
  }
  if (network.band === "5" || network.band === "6")
    io.out(
      "The boards use 2.4 GHz Wi-Fi. This works when your router uses one name for all its bands, as most home routers do.",
    );
  if (!yes) {
    const name = new TextDecoder("utf-8", { ignoreBOM: true }).decode(network.name);
    const answer = await io.ask(
      `This computer is on the Wi-Fi network "${printable(name)}". Use it for your sirens and for device updates? [y/N] `,
    );
    if (!/^y(?:es)?$/iu.test(answer.trim())) {
      io.err("Wi-Fi setup was cancelled.");
      return err(ExitCode.Refused);
    }
  }
  return ok(network);
}

/** Captures one saved password with its spaces intact and reports failure without tool output. */
export async function savedWifiPassword(
  name: string,
  platform: NodeJS.Platform,
  run: HostTool,
  netsh = netshPath,
): Promise<Result<string, "passwordUnavailable">> {
  const unavailable = err("passwordUnavailable" as const);
  switch (platform) {
    case "win32": {
      const exe = netsh();
      if (exe === undefined) return unavailable;
      const result = await run([exe, "wlan", "show", "profile", `name=${name}`, "key=clear"]);
      const password = result.isOk() ? parseWindowsPassword(result.value) : undefined;
      return password === undefined ? unavailable : ok(password);
    }
    case "darwin":
    case "linux": {
      const result = await run(
        platform === "darwin"
          ? [
              "/usr/bin/security",
              "find-generic-password",
              "-D",
              "AirPort network password",
              "-a",
              name,
              "-w",
            ]
          : [
              "/usr/bin/nmcli",
              "-s",
              "-e",
              "no",
              "-g",
              "802-11-wireless-security.psk",
              "connection",
              "show",
              "id",
              name,
            ],
      );
      if (result.isErr()) return unavailable;
      const password = result.value.replace(/\r?\n$/u, "");
      return (password === "--" && platform === "linux") ||
        password.length === 0 ||
        /[\r\n]/u.test(password) ||
        password.includes("\0")
        ? unavailable
        : ok(password);
    }
    default:
      return unavailable;
  }
}

/** Makes the same local control command as the typed form after the OS approves access. */
export async function hostWifiCommand(
  network: Wifi,
  io: HostWifiIo,
): Promise<Result<SiteWifiCommand, ExitCode>> {
  const name = new TextDecoder("utf-8", { ignoreBOM: true }).decode(network.name);
  if (network.security === "open") return ok({ kind: "siteWifi", name, password: "" });
  const platform = io.platform ?? process.platform;
  const found = await savedWifiPassword(name, platform, io.hostTool ?? runHostTool);
  if (found.isErr()) {
    io.err(
      platform === "linux"
        ? "The saved Wi-Fi password could not be read. Run this command with sudo."
        : "The system did not provide the saved Wi-Fi password.",
    );
    return err(ExitCode.Refused);
  }
  return ok({ kind: "siteWifi", name, password: found.value });
}
