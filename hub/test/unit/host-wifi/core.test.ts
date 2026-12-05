import { expect, test } from "bun:test";
import { formatResult } from "../../../cli/format.ts";
import type { HostNetwork } from "../../../src/core/model/events.ts";
import type { Effect } from "../../../src/core/model/effects.ts";
import { recipientsOf } from "../../../src/core/notify/handle.ts";
import { MODULES } from "../../../src/core/step.ts";
import { ANNA, BEN, Hub, household, role, testModules } from "../people/support/hub.ts";

const FIVE_MINUTES = 300_000;
const EVENT = "hub_network_changed";
const ALT = "Test café";

/** Boots the real site, audit, control and notification handlers with synthetic people. */
function home(): Hub {
  const hub = new Hub(testModules({ notify: MODULES.notify }));
  hub.boot(
    household({ userManagement: true, roles: [role(ANNA, true, true), role(BEN, false, false)] }),
  );
  return hub;
}

/** Supplies an observation without querying the OS. */
function wifi(hub: Hub, name: string, band: "2.4" | "5" = "2.4"): void {
  hub.input({
    kind: "hostNetwork",
    network: { kind: "wifi", name: new TextEncoder().encode(name), band, security: "personal" },
  });
}

/** Reads the two network lines through the real control handler and CLI formatter. */
function computerLines(hub: Hub): readonly string[] {
  return hub
    .command({ kind: "siteShow" })
    .flatMap((effect) =>
      effect.kind === "respond" && effect.reply.ok && effect.reply.result.kind === "siteShow"
        ? formatResult(effect.reply.result).filter(
            (line) => line.startsWith("THIS COMPUTER") || line.startsWith("The site's Wi-Fi"),
          )
        : [],
    );
}

/** Collects only the effects for the host network event. */
function networkRecords(effects: readonly Effect[]) {
  return effects.flatMap((effect) =>
    effect.kind === "record" &&
    effect.record.kind === "hubEvent" &&
    effect.record.row.code === EVENT
      ? [effect.record.row]
      : [],
  );
}

test("a continuous departure warns after exactly five minutes and notifies only managers", () => {
  const hub = home();
  wifi(hub, "home");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES - 1))).toEqual([]);
  const effects = hub.advance(1);
  const rows = networkRecords(effects);
  expect(rows.map((row) => [row.level, row.detail])).toEqual([["warning", '{"nameLength":10}']]);
  const notices = effects.flatMap((effect) =>
    effect.kind === "record" &&
    effect.record.kind === "notification" &&
    effect.record.row.kind === EVENT
      ? [[effect.record.row.category, effect.record.row.deviceId, recipientsOf(effect.record.row)]]
      : [],
  );
  expect(notices).toEqual([["hub", null, [ANNA]]]);
  expect(hub.state.site.row.wifiVersion).toBe(1);
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
});

test("returning to the site's Wi-Fi after four minutes cancels the notice", () => {
  const hub = home();
  wifi(hub, "home");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(240_000))).toEqual([]);
  wifi(hub, "home");
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
});

test("a departure is not inferred before observing the site's Wi-Fi", () => {
  const hub = home();
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
});

test.each(["cable", "none"] as const)("%s cancels a pending Wi-Fi departure", (kind) => {
  const hub = home();
  wifi(hub, "home");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(240_000))).toEqual([]);
  hub.input({ kind: "hostNetwork", network: { kind } });
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES - 1))).toEqual([]);
  expect(networkRecords(hub.advance(1))).toHaveLength(1);
});

test("another name starts a new deadline and an already reported name gives no second notice", () => {
  const hub = home();
  wifi(hub, "home");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES - 1))).toEqual([]);
  wifi(hub, "Other test");
  expect(networkRecords(hub.advance(1))).toEqual([]);
  wifi(hub, "Other test", "5");
  expect(networkRecords(hub.advance(FIVE_MINUTES - 1))).toHaveLength(1);
  wifi(hub, "home");
  wifi(hub, "Other test");
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toHaveLength(1);
});

test("setting different site credentials resets the departure and its reported names", () => {
  const hub = home();
  wifi(hub, "home");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toHaveLength(1);
  hub.command({ kind: "siteWifi", name: "Test reset", password: "test-password-1" });
  wifi(hub, "different");
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toEqual([]);
  wifi(hub, "Test reset");
  wifi(hub, ALT);
  expect(networkRecords(hub.advance(FIVE_MINUTES))).toHaveLength(1);
});

test("site show adds the private connection status and only shows the command for a mismatch", () => {
  const hub = home();
  expect(computerLines(hub)).toEqual(["THIS COMPUTER  not known"]);
  for (const [kind, line] of [
    ["cable", "THIS COMPUTER  on a cable"],
    ["none", "THIS COMPUTER  not on a network"],
  ] as const satisfies readonly [HostNetwork["kind"], string][]) {
    hub.input({ kind: "hostNetwork", network: { kind } });
    expect(computerLines(hub)).toEqual([line]);
  }
  wifi(hub, "home");
  expect(computerLines(hub)).toEqual(['THIS COMPUTER  Wi-Fi "home"']);
  wifi(hub, ALT);
  expect(computerLines(hub)).toEqual([
    'THIS COMPUTER  Wi-Fi "Test café"',
    "The site's Wi-Fi is \"home\". Run hsn site wifi --from-this-computer to use this computer's network.",
  ]);
  hub.command({ kind: "siteWifi", name: "", password: "" });
  expect(computerLines(hub)).toEqual(['THIS COMPUTER  Wi-Fi "Test café"']);
});
