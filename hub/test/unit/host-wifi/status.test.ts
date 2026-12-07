/** The v2 site status joins the host observation, registry, and Wi-Fi reports. */
import { expect, test } from "bun:test";
import { ByteWriter, Role } from "@hsn/protocol";
import type { AppOpReplyV2 } from "@hsn/protocol/app";
import { deviceId } from "../../../src/core/model/ids.ts";
import { DeviceState } from "../../../src/core/model/rows.ts";
import { Disk, PhoneHub, replyTo } from "../app/support/phone-hub.ts";
import { ANNA_PHONE, device, HALL_SIREN, siteRow } from "../people/support/hub.ts";

const SSID = "Example-Net";
const name = new TextEncoder().encode(SSID);
const current = deviceId(22);
const waiting = deviceId(23);
const failed = deviceId(24);
const unknown = deviceId(25);

/** Sends the status read over an actual v2 core session and returns its successful body. */
function status(hub: PhoneHub) {
  const conn = hub.connect(ANNA_PHONE);
  const { effects } = hub.request(conn, ANNA_PHONE, { op: "site.wifiStatus", body: {} });
  const reply = replyTo(effects, conn);
  return reply.ok ? reply.body : reply.error;
}

test("paired sirens and gateways report current, waiting, notJoined, or unknown", () => {
  const disk = new Disk();
  disk.rows.site = siteRow({
    wifiName: name,
    wifiVersion: 8,
    wifiFailedDevices: new ByteWriter().u32(failed).u32(current).finish(),
  });
  disk.rows.devices.set(current, device(current, Role.Gateway, "current"));
  disk.rows.devices.set(waiting, device(waiting, Role.Siren, "waiting"));
  disk.rows.devices.set(failed, device(failed, Role.Gateway, "failed"));
  disk.rows.devices.set(unknown, {
    ...device(unknown, Role.Siren, "unknown"),
    state: DeviceState.Paired,
  });
  const removed = deviceId(26);
  disk.rows.devices.set(removed, {
    ...device(removed, Role.Siren, "removed"),
    state: DeviceState.Removed,
  });
  const hub = new PhoneHub(disk).boot();
  hub.input({
    kind: "hostNetwork",
    network: { kind: "wifi", name, band: "2.4", security: "personal" },
  });
  hub.state = {
    ...hub.state,
    site: {
      ...hub.state.site,
      wifiReports: new Map([
        [HALL_SIREN, { held: 7, notJoined: 8 }],
        [current, { held: 8 }],
        [waiting, { held: 7 }],
      ]),
    },
  };
  expect(status(hub)).toEqual({
    version: 8,
    hubComputer: { state: "wifi", name: SSID, sameAsSite: true, canReadPassword: false },
    devices: [
      { id: HALL_SIREN, state: "notJoined" },
      { id: current, state: "current" },
      { id: waiting, state: "waiting" },
      { id: failed, state: "notJoined" },
      { id: unknown, state: "unknown" },
    ],
  } satisfies AppOpReplyV2<"site.wifiStatus">);
  expect(status(hub.restart())).toMatchObject({
    hubComputer: { state: "unknown" },
    devices: [
      { id: HALL_SIREN, state: "unknown" },
      { id: current, state: "notJoined" },
      { id: waiting, state: "unknown" },
      { id: failed, state: "notJoined" },
      { id: unknown, state: "unknown" },
    ],
  });
});

test("site with no Wi-Fi exposes connection state but has version zero", () => {
  const disk = new Disk();
  disk.rows.site = siteRow({ wifiName: new Uint8Array() });
  const hub = new PhoneHub(disk).boot();
  expect(status(hub)).toMatchObject({ version: 0, hubComputer: { state: "unknown" } });
  for (const kind of ["cable", "none"] as const) {
    hub.input({ kind: "hostNetwork", network: { kind } });
    expect(status(hub)).toMatchObject({ version: 0, hubComputer: { state: kind } });
  }
  hub.input({
    kind: "hostNetwork",
    network: { kind: "wifi", name, band: "2.4", security: "personal" },
  });
  expect(status(hub)).toMatchObject({
    version: 0,
    hubComputer: { state: "wifi", name: SSID, sameAsSite: false, canReadPassword: false },
  });
  hub.input({ kind: "hostWifiHelperReady", ready: true });
  expect(status(hub)).toMatchObject({ hubComputer: { canReadPassword: true } });
  hub.input({ kind: "hostWifiHelperReady", ready: false });
  expect(status(hub)).toMatchObject({ hubComputer: { canReadPassword: false } });
});
