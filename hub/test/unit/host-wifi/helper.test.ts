/** The password reader and the network probes in these tests use fixture data only. */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok } from "neverthrow";
import { programRole } from "../../../packaging/shared/program.ts";
import { answerWifiHelper, windowsWifiHelper } from "../../../src/shell/host-wifi/helper.ts";
import type { Wifi } from "../../../src/shell/host-wifi/index.ts";
import { exchangeWifi, serveWifiOnce } from "../../../src/shell/safe/host-wifi-helper.ts";

const SSID = "Example-Net";
const bytes = new TextEncoder();
const WIFI: Wifi = {
  kind: "wifi",
  name: bytes.encode(SSID),
  band: "2.4",
  security: "personal",
  windowsProfile: "Example profile",
  windowsInterface: "Example adapter",
};
let socketFolder: string | undefined;

afterEach(() => {
  if (socketFolder === undefined) return;
  rmSync(socketFolder, { recursive: true, force: true });
  socketFolder = undefined;
});

/** Supplies the fixture connection with no system call. */
const onWifi = () => Promise.resolve(WIFI);

test("the packaged executable recognises only the helper's fixed argument", () => {
  expect(programRole(["--host-wifi-helper"])).toBe("wifiHelper");
  expect(programRole(["--host-wifi-helper", SSID])).toBe("hub");
  expect(programRole(["--data", "fixture-folder"])).toBe("hub");
});

test("a probe and a read off Wi-Fi make no password request", async () => {
  let reads = 0;
  /** Counts attempted password calls without touching Windows. */
  const password = () => {
    reads++;
    return Promise.resolve(ok("fixture-password"));
  };
  expect(await answerWifiHelper("probe", onWifi, password)).toEqual({ kind: "ready" });
  expect(
    await answerWifiHelper("read", () => Promise.resolve({ kind: "cable" }), password),
  ).toEqual({
    kind: "notWifi",
  });
  expect(reads).toBe(0);
});

test("uses the active Windows profile, and discards its answer if the connection changed", async () => {
  const lookedUp: [string, string | undefined][] = [];
  /** Supplies a fake key and records the requested profile and interface. */
  const password = (profile: string, adapter: string | undefined) => {
    lookedUp.push([profile, adapter]);
    return Promise.resolve(ok(" fixture-password "));
  };
  expect(await answerWifiHelper("read", onWifi, password)).toEqual({
    kind: "wifi",
    name: SSID,
    password: " fixture-password ",
  });
  let observations = 0;
  expect(
    await answerWifiHelper(
      "read",
      () =>
        Promise.resolve(
          observations++ === 0
            ? WIFI
            : {
                ...WIFI,
                windowsProfile: "Other fixture profile",
              },
        ),
      password,
    ),
  ).toEqual({ kind: "notWifi" });
  expect(lookedUp).toEqual([
    ["Example profile", "Example adapter"],
    ["Example profile", "Example adapter"],
  ]);
});

test("the hub checks the confirmed name both before the helper call and against its reply", async () => {
  const modes: string[] = [];
  const adapter = windowsWifiHelper("win32", onWifi, (mode) => {
    modes.push(mode);
    return Promise.resolve({ kind: "wifi", name: "Other-Example", password: "fixture-password" });
  });
  expect(await adapter.read("Other-Example")).toEqual({ ok: false, reason: "networkChanged" });
  expect(modes).toEqual([]);
  expect(await adapter.read(SSID)).toEqual({ ok: false, reason: "networkChanged" });
  expect(modes).toEqual(["read"]);
});

test("keeps missing service, no saved key, and a failed read distinct", async () => {
  expect(await windowsWifiHelper("linux", onWifi).read(SSID)).toEqual({
    ok: false,
    reason: "helperUnavailable",
  });
  expect(
    await windowsWifiHelper("win32", onWifi, () => Promise.resolve(undefined)).read(SSID),
  ).toEqual({
    ok: false,
    reason: "helperUnavailable",
  });
  for (const kind of ["noSavedPassword", "readFailed"] as const) {
    expect(await answerWifiHelper("read", onWifi, () => Promise.resolve(err(kind)))).toEqual({
      kind,
    });
    expect(
      await windowsWifiHelper("win32", onWifi, () => Promise.resolve({ kind })).read(SSID),
    ).toEqual({
      ok: false,
      reason: kind,
    });
  }
});

test("the local socket serves a single password-free response and stops", async () => {
  socketFolder = mkdtempSync(join(tmpdir(), "hsn-wifi-"));
  const path = join(socketFolder, "answer.sock");
  const modes: string[] = [];
  const served = serveWifiOnce(
    path,
    (mode) => {
      modes.push(mode);
      return Promise.resolve({ kind: "notWifi" });
    },
    750,
  );
  expect((await exchangeWifi(path, "probe", 500)).unwrapOr(undefined)).toEqual({
    kind: "notWifi",
  });
  expect(await served).toBe(0);
  expect((await exchangeWifi(path, "probe", 100)).isErr()).toBe(true);
  expect(modes).toEqual(["probe"]);
});
