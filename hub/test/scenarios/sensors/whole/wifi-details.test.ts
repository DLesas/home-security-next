/** D151 over authenticated device packets, real hub handlers and a private temporary database. */
import { expect, test } from "bun:test";
import { MessageType, type Message } from "@hsn/protocol";
import { type DeviceId, personId } from "../../../../src/core/model/ids.ts";
import { PacketPath } from "../../../../src/core/model/rows.ts";
import type { StoreOp } from "../../../../src/core/model/store.ts";
import { recipientsOf } from "../../../../src/core/notify/handle.ts";
import { siteRowAt } from "../bench.ts";
import { RekeyHub, SECOND } from "./support.ts";

/** Sets the test home's Wi-Fi through the normal console command. */
function setWifi(hub: RekeyHub, password = "test-password-1", name = "test-network"): void {
  expect(hub.command({ kind: "siteWifi", name, password })?.ok).toBe(true);
}

/** Reads only version numbers from the device's authenticated Wi-Fi details. */
function versions(device: { readonly took: readonly Message[] }): number[] {
  return device.took.flatMap((m) => (m.type === MessageType.WifiDetails ? [m.version] : []));
}

/** Reads just the site's persistent version counter. */
function version(hub: RekeyHub): number | undefined {
  return hub.store.db.query<{ wifi_version: number }, []>("SELECT wifi_version FROM site").get()
    ?.wifi_version;
}

/** The stored notifications for devices that could not join. */
function failures(hub: RekeyHub) {
  return hub.records.flatMap((r) =>
    r.kind === "notification" && r.row.kind === "wifi_not_joined" ? [r.row] : [],
  );
}

/** Seeds one manager and one person with only device-view permission. */
function people(siren: DeviceId): readonly StoreOp[] {
  const manager = personId(1);
  const viewer = personId(2);
  return [
    {
      table: "people",
      op: "upsert",
      row: { id: manager, name: "Manager", createdMs: 1, removedMs: null, revision: 1 },
    },
    {
      table: "people",
      op: "upsert",
      row: { id: viewer, name: "Viewer", createdMs: 1, removedMs: null, revision: 1 },
    },
    { table: "people_settings", op: "upsert", row: { userManagement: true } },
    {
      table: "person_roles",
      op: "upsert",
      row: { personId: manager, manageSystem: true, manageUsers: true, revision: 1 },
    },
    {
      table: "person_roles",
      op: "upsert",
      row: { personId: viewer, manageSystem: false, manageUsers: false, revision: 1 },
    },
    {
      table: "permissions",
      op: "upsert",
      row: { personId: viewer, deviceId: siren, view: true, manage: false },
    },
  ];
}

test("a siren receives both paths, repeats at the settings pace, and stops once held", async () => {
  const hub = await RekeyHub.create();
  const { siren } = hub.members;
  hub.advance(5 * SECOND);
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 0, notJoined: 0 }));
  setWifi(hub);
  expect(versions(siren)).toEqual([1]);
  const tx = hub.records.flatMap((r) =>
    r.kind === "tx" && r.row.type === MessageType.WifiDetails ? [r.row] : [],
  );
  expect(tx.map((r) => r.path).sort()).toEqual([PacketPath.Lora, PacketPath.Wifi].sort());
  expect(tx.map((r) => [...r.body])).toEqual([[1], [1]]);
  setWifi(hub);
  expect(versions(siren)).toEqual([1]);
  expect(version(hub)).toBe(1);

  const pace = hub.rules.siteMove.sirenSettingsRepeatMs * 1000;
  hub.advance(pace - 1);
  expect(versions(siren)).toEqual([1]);
  hub.advance(1);
  expect(versions(siren)).toEqual([1, 1]);
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 1, notJoined: 0 }));
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 1, notJoined: 0 }));
  const held = hub.records.flatMap((r) =>
    r.kind === "hubEvent" && r.row.code === "wifi_version_held" ? [r.row.detail] : [],
  );
  expect(held).toEqual([JSON.stringify({ device: siren.id, version: 1 })]);
  hub.advance(pace * 2);
  expect(versions(siren)).toEqual([1, 1]);
  expect(hub.reports).toEqual([]);
});

test("Wi-Fi details wait for an in-flight siren command to confirm", async () => {
  const hub = await RekeyHub.create();
  const { siren } = hub.members;
  hub.advance(5 * SECOND);
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 0, notJoined: 0 }));
  expect(hub.command({ kind: "sirenTest", name: siren.name, seconds: 5 })?.ok).toBe(true);
  expect(siren.took.at(-1)?.type).toBe(MessageType.SirenCommand);
  setWifi(hub);
  expect(versions(siren)).toEqual([]);
  hub.sirenWifi(siren.report(1, 1, undefined, { held: 0, notJoined: 0 }));
  expect(versions(siren)).toEqual([1]);
  expect(hub.reports).toEqual([]);
});

test("the siren's failure is told once to managers, survives restart, and allows the next version", async () => {
  const hub = await RekeyHub.create({ seed: ({ siren }) => people(siren.id) });
  const { siren } = hub.members;
  hub.advance(5 * SECOND);
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 0, notJoined: 0 }));
  setWifi(hub);
  const failed = { held: 0, notJoined: 1 };
  hub.sirenWifi(siren.report(0, 1, undefined, failed));
  hub.radio(siren.report(0, 1, undefined, failed));
  expect(failures(hub).map((row) => [row.deviceId, recipientsOf(row)])).toEqual([
    [siren.id, [personId(1)]],
  ]);
  hub.restart();
  hub.sirenWifi(siren.report(0, 1, undefined, failed));
  hub.advance(hub.rules.siteMove.sirenSettingsRepeatMs * 1000);
  expect(failures(hub)).toHaveLength(1);
  expect(versions(siren)).toEqual([1]);
  setWifi(hub, "test-password-2");
  expect(versions(siren)).toEqual([1, 2]);
  hub.sirenWifi(siren.report(0, 1, undefined, { held: 0, notJoined: 2 }));
  expect(failures(hub).map((row) => row.deviceId)).toEqual([siren.id, siren.id]);
  expect(hub.reports).toEqual([]);
});

test("a legacy siren report and a legacy gateway Hello lead to no Wi-Fi sends", async () => {
  const hub = await RekeyHub.create();
  const { siren, gateway } = hub.members;
  hub.advance(5 * SECOND);
  hub.sirenWifi(siren.report());
  setWifi(hub);
  hub.reconnectGateway(gateway.hello());
  hub.advance(180 * SECOND);
  expect(versions(siren)).toEqual([]);
  expect(versions(gateway)).toEqual([]);
  expect(hub.reports).toEqual([]);
});

test("a stale gateway Hello gets details after Welcome, and a live gateway gets the next version", async () => {
  const hub = await RekeyHub.create();
  const { gateway } = hub.members;
  setWifi(hub);
  const before = gateway.took.length;
  hub.reconnectGateway(gateway.hello({ held: 0, notJoined: 0 }));
  expect(gateway.took.slice(before).map((m) => m.type)).toEqual([
    MessageType.Welcome,
    MessageType.GatewaySettings,
    MessageType.WifiDetails,
  ]);
  setWifi(hub, "test-password-2");
  expect(versions(gateway)).toEqual([1, 2]);
  hub.reconnectGateway(gateway.hello({ held: 1, notJoined: 2 }));
  hub.reconnectGateway(gateway.hello({ held: 1, notJoined: 2 }));
  expect(versions(gateway)).toEqual([1, 2]);
  expect(failures(hub).map((row) => row.deviceId)).toEqual([gateway.id]);
  expect(hub.reports).toEqual([]);
});

test("a cleared network sends nothing and the counter wraps past zero", async () => {
  const hub = await RekeyHub.create({
    seed: () => [
      {
        table: "site",
        op: "upsert",
        row: siteRowAt(5, { wifiName: new TextEncoder().encode("test-network"), wifiVersion: 254 }),
      },
    ],
  });
  const { gateway } = hub.members;
  hub.reconnectGateway(gateway.hello({ held: 254, notJoined: 0 }));
  setWifi(hub, "", "");
  expect(version(hub)).toBe(255);
  expect(versions(gateway)).toEqual([]);
  hub.restart();
  expect(version(hub)).toBe(255);
  hub.reconnectGateway(gateway.hello({ held: 254, notJoined: 0 }));
  expect(versions(gateway)).toEqual([]);
  setWifi(hub);
  expect(version(hub)).toBe(1);
  expect(versions(gateway)).toEqual([1]);
  expect(hub.reports).toEqual([]);
});
