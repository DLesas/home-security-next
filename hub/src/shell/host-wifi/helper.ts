/** The helper always derives the network and its saved profile from the running computer. */
import type { HostWifiRead } from "../../core/model/events.ts";
import { windowsLinkState } from "../safe/host-wifi-windows.ts";
import {
  callWifiHelper,
  serveWifiOnce,
  wifiHelperSocket,
  WIFI_HELPER_TIMEOUT_MS,
  type WifiHelperMode,
  type WifiHelperReply,
} from "../safe/host-wifi-helper.ts";
import { readHostNetwork, type ReadHostNetwork, type Wifi, windowsPassword } from "./index.ts";

const NETWORK_MS = 2500;

/** Bounds the service's lookup while leaving the interactive CLI fallback's timing intact. */
function readWindowsPassword(profile: string, adapter: string) {
  return windowsPassword(profile, adapter, undefined, undefined, 3000);
}

/** Bounds each observation so there is time for the password lookup and second observation. */
async function observeWindows(): ReturnType<ReadHostNetwork> {
  const network = await readHostNetwork("win32", undefined, NETWORK_MS);
  return network.kind === "unknown" && windowsLinkState().unwrapOr(undefined) === "none"
    ? { kind: "none" }
    : network;
}

/** Decodes the SSID the protocol exposes, preserving whitespace and a leading BOM. */
function hostName(wifi: Wifi): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(wifi.name);
}

/** Answers a password-free probe or reads and rechecks the currently connected profile. */
export async function answerWifiHelper(
  mode: WifiHelperMode,
  readNetwork: ReadHostNetwork = observeWindows,
  readPassword = readWindowsPassword,
): Promise<WifiHelperReply> {
  const before = await readNetwork();
  if (before.kind === "unknown") return { kind: "readFailed" };
  if (before.kind !== "wifi") return { kind: "notWifi" };
  if (mode === "probe") return { kind: "ready" };
  const name = hostName(before);
  if (before.security === "enterprise") return { kind: "noSavedPassword" };
  let password = "";
  if (before.security !== "open") {
    if (before.windowsProfile === undefined) return { kind: "noSavedPassword" };
    if (before.windowsInterface === undefined) return { kind: "readFailed" };
    const saved = await readPassword(before.windowsProfile, before.windowsInterface);
    if (saved.isErr()) return { kind: saved.error };
    password = saved.value;
  }
  const after = await readNetwork();
  if (after.kind === "unknown") return { kind: "readFailed" };
  if (
    after.kind !== "wifi" ||
    hostName(after) !== name ||
    after.windowsProfile !== before.windowsProfile ||
    after.windowsInterface !== before.windowsInterface
  )
    return { kind: "notWifi" };
  return { kind: "wifi", name, password };
}

/** Starts only the helper socket, without opening any hub data or production ports. */
export async function runWifiHelper(): Promise<number> {
  const socket = wifiHelperSocket();
  return socket === undefined ? 1 : serveWifiOnce(socket, answerWifiHelper);
}

/** Manages the one demand service used for capability probes and confirmed password reads. */
export function windowsWifiHelper(
  platform = process.platform,
  observe: ReadHostNetwork = observeWindows,
  call = callWifiHelper,
) {
  let active = false;
  /** Releases the service for the next request when a read or probe settles. */
  function release(): void {
    active = false;
  }

  /** Checks the local observation against the name confirmed by the person. */
  async function readConfirmed(name: string, deadline: number): Promise<HostWifiRead> {
    const network = await observe();
    if (network.kind === "unknown") return { ok: false, reason: "readFailed" };
    if (network.kind !== "wifi" || hostName(network) !== name)
      return { ok: false, reason: "networkChanged" };
    const answer = await call("read", deadline);
    if (answer === undefined) return { ok: false, reason: "helperUnavailable" };
    if (answer.kind === "notWifi" || (answer.kind === "wifi" && answer.name !== name))
      return { ok: false, reason: "networkChanged" };
    if (answer.kind !== "wifi")
      return { ok: false, reason: answer.kind === "noSavedPassword" ? answer.kind : "readFailed" };
    const bytes = new TextEncoder();
    return { ok: true, name: bytes.encode(answer.name), password: bytes.encode(answer.password) };
  }

  return {
    /** Gets a fresh health answer without reading a password. */
    async probe(): Promise<"ready" | "notWifi" | "unavailable" | undefined> {
      if (platform !== "win32" || active) return undefined;
      active = true;
      const answer = await call("probe").finally(release);
      return answer?.kind === "ready" || answer?.kind === "notWifi" ? answer.kind : "unavailable";
    },
    /** Checks the confirmed name before requesting a password and before sending it to the core. */
    async read(name: string): Promise<HostWifiRead> {
      if (platform !== "win32" || active) return { ok: false, reason: "helperUnavailable" };
      active = true;
      return readConfirmed(name, performance.now() + WIFI_HELPER_TIMEOUT_MS).finally(release);
    },
  };
}
