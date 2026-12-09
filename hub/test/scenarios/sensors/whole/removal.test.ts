import { describe, expect, test } from "bun:test";
import { MessageType, SirenReportReason, TransmitWhen } from "@hsn/protocol";
import { formatResult } from "../../../../cli/format.ts";
import { DeviceState, PacketPath, TxOutcome } from "../../../../src/core/model/rows.ts";
import { recordJson } from "../../../../src/shell/control/records.ts";
import { doorOpen, heartbeat, MINUTE, RekeyHub, SECOND } from "./support.ts";

/** Whether the old packet key is still available to the hub. */
function hasKey(hub: RekeyHub, device: number): boolean {
  return hub.keyRows().some(({ id }) => id === device);
}

/** Removed packets sent for a device, including the selected path and time. */
function removedPackets(hub: RekeyHub, device: number) {
  return hub.records.flatMap((record) =>
    record.kind === "tx" &&
    record.row.deviceId === device &&
    record.row.type === MessageType.Removed
      ? [record.row]
      : [],
  );
}

describe("pending device removal", () => {
  test("hsn log shows an authenticated packet received during removal and marks it", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    hub.radio(sensor.packet(heartbeat()));
    expect(hub.command({ kind: "deviceRemove", name: sensor.name })?.ok).toBe(true);
    const row =
      hub.loop.state.registry.devices.get(sensor.id) ?? expect.unreachable("no sensor row");
    expect(row.state).toBe(DeviceState.Removing);
    const counter = sensor.counter;
    const packet = sensor.packet(heartbeat());
    hub.radio(packet);
    hub.radio(packet);

    expect(hub.store.writer.flush("log").isOk()).toBe(true);
    const rx = hub.store.reader.query({ device: row.name, logKind: "rx" })._unsafeUnwrap();
    expect(rx.map((record) => record.kind === "rx" && record.row.counter)).toEqual([
      counter - 1,
      counter,
    ]);
    const records = hub.store.reader.query({})._unsafeUnwrap();
    const lines = formatResult({ kind: "log", records: records.map(recordJson) });
    const markers = lines.filter((line) => line.includes("removing_packet"));
    expect(markers).toHaveLength(1);
    expect(markers[0]).toContain(`rx device ${sensor.id} (removing) #${counter}`);
    expect(
      lines.some((line) => line.includes(`rx device ${sensor.id} Heartbeat #${counter} `)),
    ).toBe(true);
  });

  test("answers a no-reply heartbeat at its scheduled moment and a door report immediately, without acting", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    expect(hub.command({ kind: "arm", sensors: [sensor.name], continue: true })?.ok).toBe(true);
    const since = hub.records.length;
    const reply = hub.command({ kind: "deviceRemove", name: sensor.name });
    if (reply?.ok !== true) return expect.unreachable("remove refused");
    expect(formatResult(reply.result)).toEqual([
      "removing front: it is told at its next report, within about 3 minutes; if it is out of range, reset it with its button",
    ]);
    expect(hasKey(hub, sensor.id)).toBe(true);
    expect(hub.loop.state.alarm.sensors.has(sensor.id)).toBe(false);
    const gateway = hub.members.gateway;
    const first = gateway.took.length;
    const packet = sensor.packet(heartbeat());
    hub.radio(packet);
    const heartbeatSend = gateway.took
      .slice(first)
      .find((m) => m.type === MessageType.TransmitRequest);
    expect(heartbeatSend).toMatchObject({
      when: TransmitWhen.AtTime,
      gatewayTimeMicros: hub.clock.trueUs + 1_000_000,
      dataRate: 5,
    });
    expect(sensor.took.at(-1)).toEqual({ type: MessageType.Removed });
    hub.radio(packet);
    expect(removedPackets(hub, sensor.id)).toHaveLength(1);

    hub.advance(MINUTE);
    const before = gateway.took.length;
    hub.radio(sensor.packet(doorOpen()));
    expect(
      gateway.took.slice(before).find((m) => m.type === MessageType.TransmitRequest),
    ).toMatchObject({
      when: TransmitWhen.AsSoonAsPossible,
      dataRate: 5,
    });
    expect(removedPackets(hub, sensor.id).map((packet) => packet.outcome)).toEqual([
      TxOutcome.Sent,
      TxOutcome.Sent,
    ]);
    expect(hub.decisions("countdown_started", sensor.id)).toHaveLength(0);
    expect(hub.decisions("alarm", sensor.id)).toHaveLength(0);
    hub.advance(3 * MINUTE + 30 * SECOND - 1);
    expect(hasKey(hub, sensor.id)).toBe(true);
    hub.advance(1);
    expect(hub.decisions("device_told_removed", sensor.id)).toHaveLength(1);
    expect(hasKey(hub, sensor.id)).toBe(false);
    expect(hub.resumePoint(sensor.id)).toBeUndefined();
    expect(
      hub.records
        .slice(since)
        .some((record) => record.kind === "notification" && record.row.deviceId === sensor.id),
    ).toBe(false);
  });

  test("keeps a pending removal and its original deadline across a restart", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    hub.command({ kind: "deviceRemove", name: sensor.name });
    const removedMs = hub.loop.state.registry.devices.get(sensor.id)?.removedMs;
    hub.advance(9 * MINUTE);
    hub.restart();
    expect(hub.loop.state.registry.devices.get(sensor.id)).toMatchObject({
      state: DeviceState.Removing,
      removedMs,
    });
    expect(hub.loop.state.alarm.sensors.has(sensor.id)).toBe(false);
    expect(hub.loop.state.site.sensors.has(sensor.id)).toBe(false);
    expect(hasKey(hub, sensor.id)).toBe(true);
    hub.advance(55 * SECOND - 1);
    expect(hasKey(hub, sensor.id)).toBe(true);
    hub.advance(1);
    expect(hub.decisions("device_removal_unconfirmed", sensor.id)).toHaveLength(1);
    expect(hasKey(hub, sensor.id)).toBe(false);
  });

  test("allows three long intervals and thirty seconds before forgetting an unheard sensor", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    expect(hub.command({ kind: "sensorSet", name: sensor.name, heartbeat: 20 })?.ok).toBe(true);
    hub.command({ kind: "deviceRemove", name: sensor.name });
    hub.advance(15 * MINUTE + 30 * SECOND - 1);
    expect(hasKey(hub, sensor.id)).toBe(true);
    hub.advance(1);
    expect(hub.decisions("device_removal_unconfirmed", sensor.id)).toHaveLength(1);
    expect(hasKey(hub, sensor.id)).toBe(false);
  });

  test("answers the sensor after restarting while it is removing", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    hub.command({ kind: "deviceRemove", name: sensor.name });
    hub.restart();
    hub.radio(sensor.packet(heartbeat()));
    expect(sensor.took.at(-1)).toEqual({ type: MessageType.Removed });
    hub.advance(3 * MINUTE + 30 * SECOND);
    expect(hub.decisions("device_told_removed", sensor.id)).toHaveLength(1);
  });

  test("keeps confirmed radio delivery across a restart during the quiet period", async () => {
    const hub = await RekeyHub.create();
    const sensor = hub.members.sensors[0] ?? expect.unreachable("no sensor");
    hub.command({ kind: "deviceRemove", name: sensor.name });
    hub.radio(sensor.packet(heartbeat()));
    expect(removedPackets(hub, sensor.id)).toHaveLength(1);
    hub.advance(MINUTE);
    hub.restart();
    hub.advance(145 * SECOND - 1);
    expect(hasKey(hub, sensor.id)).toBe(true);
    hub.advance(1);
    expect(hub.decisions("device_told_removed", sensor.id)).toHaveLength(1);
    expect(hasKey(hub, sensor.id)).toBe(false);
  });

  test("tells the siren on both paths, repeats at 2 and 5 seconds, then stops on link closure", async () => {
    const hub = await RekeyHub.create();
    const siren = hub.members.siren;
    hub.sirenWifi(siren.report(SirenReportReason.Regular));
    const reply = hub.command({ kind: "deviceRemove", name: siren.name });
    if (reply?.ok !== true) return expect.unreachable("remove refused");
    expect(formatResult(reply.result)).toEqual(["removing hall: it is being told now"]);
    /** The Removed attempts on each path. */
    const paths = () => removedPackets(hub, siren.id).map((packet) => packet.path);
    expect(paths()).toEqual([PacketPath.Wifi, PacketPath.Lora]);
    expect(siren.took.at(-1)).toEqual({ type: MessageType.Removed });
    hub.advance(2 * SECOND - 1);
    expect(paths()).toHaveLength(2);
    hub.advance(1);
    expect(paths()).toEqual([PacketPath.Wifi, PacketPath.Lora, PacketPath.Wifi]);
    hub.advance(3 * SECOND);
    expect(paths()).toEqual([
      PacketPath.Wifi,
      PacketPath.Lora,
      PacketPath.Wifi,
      PacketPath.Wifi,
      PacketPath.Lora,
    ]);
    const link = hub.sirenLink ?? expect.unreachable("no siren link");
    hub.input({ kind: "linkClosed", link, reason: "remote" });
    expect(hub.decisions("device_told_removed", siren.id)).toHaveLength(1);
    expect(hasKey(hub, siren.id)).toBe(false);
    hub.advance(MINUTE);
    expect(paths()).toHaveLength(5);
  });

  test("an unreachable siren gives up at one minute", async () => {
    const hub = await RekeyHub.create();
    const siren = hub.members.siren;
    hub.command({ kind: "deviceRemove", name: siren.name });
    hub.advance(MINUTE - 1);
    expect(hasKey(hub, siren.id)).toBe(true);
    hub.advance(1);
    expect(hub.decisions("device_removal_unconfirmed", siren.id)).toHaveLength(1);
    expect(hub.decisions("siren_unreachable", siren.id)).toHaveLength(0);
    expect(hasKey(hub, siren.id)).toBe(false);
  });

  test("tells a connected gateway on its session and closes its network link", async () => {
    const hub = await RekeyHub.create();
    const gateway = hub.members.gateway;
    const link = hub.gatewayLink ?? expect.unreachable("no gateway link");
    expect(hub.command({ kind: "deviceRemove", name: gateway.name })?.ok).toBe(true);
    expect(gateway.took.at(-1)).toEqual({ type: MessageType.Removed });
    expect(hub.loop.state.links.open.has(link)).toBe(false);
    expect(hub.decisions("device_told_removed", gateway.id)).toHaveLength(1);
    expect(hasKey(hub, gateway.id)).toBe(false);
  });

  test("an offline gateway is welcomed solely to deliver Removed when it reconnects", async () => {
    const hub = await RekeyHub.create();
    const gateway = hub.members.gateway;
    const link = hub.gatewayLink ?? expect.unreachable("no gateway link");
    hub.input({ kind: "linkClosed", link, reason: "remote" });
    hub.command({ kind: "deviceRemove", name: gateway.name });
    expect(hasKey(hub, gateway.id)).toBe(true);
    const firstRecord = hub.records.length;
    const before = gateway.took.length;
    hub.reconnectGateway();
    expect(gateway.took.slice(before).map((m) => m.type)).toEqual([
      MessageType.Welcome,
      MessageType.Removed,
    ]);
    expect(hub.decisions("device_told_removed", gateway.id)).toHaveLength(1);
    expect(hasKey(hub, gateway.id)).toBe(false);
    const records = hub.records.slice(firstRecord);
    const hello = records.find(
      (record) =>
        record.kind === "rx" &&
        record.row.deviceId === gateway.id &&
        record.row.type === MessageType.Hello,
    );
    if (hello?.kind !== "rx")
      return expect.unreachable("missing receive record for the gateway's Hello");
    const lines = formatResult({ kind: "log", records: records.map(recordJson) });
    expect(lines.find((line) => line.includes("removing_packet"))).toContain(
      `rx device ${gateway.id} (removing) #${hello.row.counter}, record ${hello.row.seq}`,
    );
  });
});
