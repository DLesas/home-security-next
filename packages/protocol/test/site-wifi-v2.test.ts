/** Wire examples for the read and write operations that use the hub computer's Wi-Fi. */
import { describe, expect, test } from "bun:test";
import { APP_OPS, APP_OPS_V2, parseRequestIn } from "../src/app/index.ts";

const status = APP_OPS_V2["site.wifiStatus"];
const update = APP_OPS_V2["site.wifiFromHubComputer"];
const wifi = { state: "wifi", name: "Example-Net", sameAsSite: false, canReadPassword: true };
const devices = [
  { id: 1, state: "current" },
  { id: 2, state: "waiting" },
  { id: 3, state: "notJoined" },
  { id: 4, state: "unknown" },
];

describe("Wi-Fi operations on the v2 wire", () => {
  test("the status is a read and the update requires a sequence and the confirmed network name", () => {
    const read = { t: "req", id: 1, op: "site.wifiStatus", body: {} };
    const write = {
      t: "req",
      id: 2,
      seq: 1,
      op: "site.wifiFromHubComputer",
      body: { name: "Example-Net" },
    };
    for (const request of [read, write]) {
      expect(parseRequestIn(2, request).ok).toBe(true);
      expect(parseRequestIn(1, request).ok).toBe(false);
    }
    expect(parseRequestIn(2, { ...read, seq: 1 }).ok).toBe(false);
    expect(parseRequestIn(2, { ...write, seq: undefined }).ok).toBe(false);
    expect(status.body.safeParse({ extra: true }).success).toBe(false);
    expect(update.body.safeParse({}).success).toBe(false);
    expect(update.body.safeParse({ ...write.body, password: "fixture" }).success).toBe(false);
    expect(status.who).toBe(APP_OPS["site.show"].who);
    expect(update.who).toBe(APP_OPS_V2["site.wifi"].who);
    expect(update.reply).toBe(APP_OPS_V2["site.wifi"].reply);
  });

  test("a status reports a byte version, a connection, and strict device entries", () => {
    for (const state of ["cable", "none", "unknown"]) {
      const reply = { version: 0, hubComputer: { state }, devices: [] };
      expect(status.reply.safeParse(reply).success).toBe(true);
      expect(
        status.reply.safeParse({ ...reply, hubComputer: { state, name: "Example-Net" } }).success,
      ).toBe(false);
    }
    const reply = { version: 255, hubComputer: wifi, devices };
    expect(status.reply.safeParse(reply).success).toBe(true);
    for (const version of [-1, 0.5, 256]) {
      expect(status.reply.safeParse({ ...reply, version }).success).toBe(false);
    }
    expect(status.reply.safeParse({ ...reply, hubComputer: { state: "wifi" } }).success).toBe(
      false,
    );
    expect(
      status.reply.safeParse({ ...reply, hubComputer: { ...wifi, password: "fixture" } }).success,
    ).toBe(false);
    expect(
      status.reply.safeParse({ ...reply, devices: [{ id: 0, state: "current" }] }).success,
    ).toBe(false);
    expect(status.reply.safeParse({ ...reply, devices: [{ id: 1, state: "other" }] }).success).toBe(
      false,
    );
  });
});
