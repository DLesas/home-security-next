/** Exercises Wi-Fi status and saving through the mounted setup and device screens. */
import "./support/render";
import { afterEach, expect, spyOn, test } from "bun:test";
import {
  type AppOpBody,
  type AppOpName,
  type AppOpNameV2,
  type AppOpReplyV2,
  type DeviceObject,
  WIFI_FROM_HUB_COMPUTER_REFUSALS,
} from "@hsn/protocol/app";
import { environmentManager } from "@tanstack/react-query";
import { createElement } from "react";
import type { AnyOutcome, RequestOutcome } from "../src/hub/channel";
import type { HubClient } from "../src/hub/client";
import { clientScreen, screenAct } from "./support/client-screen";
import { setScreenFocus } from "./support/render";
import { screenWorld, textOf } from "./support/screens";
import { snapshotOf } from "./support/snapshots";

const { DeviceDetail } = await import("../src/ui/device-detail");
const { DeviceList } = await import("../src/ui/devices");
const { WifiStep } = await import("../src/ui/setup");

type WifiStatus = AppOpReplyV2<"site.wifiStatus">;
const NETWORK = "Example-Net";
const PASSWORD = "example-password";
const COMPUTER = {
  state: "wifi",
  name: NETWORK,
  sameAsSite: false,
  canReadPassword: true,
} as const;
const NETWORK_OFFER = "The hub computer is on Example-Net.";
const DISCLOSURE = "Devices and this Wi-Fi";
const TOGGLE_DEVICES = "setup-wifi-devices-toggle";
const USE_NETWORK = "setup-wifi-use-network";
const USE_NAME = "setup-wifi-use-name";
const WARNING = "Landing siren could not join this Wi-Fi. Check the name and the password.";
const SITE = snapshotOf({ boot: 1, identity: "fixture", version: "1", rev: 0 }).site;
const SAVED_SITE = { ...SITE, wifiName: NETWORK };
const DEVICE_STATE = [
  { id: 1, state: "current" },
  { id: 2, state: "waiting" },
  { id: 3, state: "notJoined" },
  { id: 4, state: "unknown" },
] as const;

/** A paired device as the snapshot describes it. */
function device(id: number, name: string, role: DeviceObject["role"]): DeviceObject {
  return {
    id,
    name,
    role,
    state: "paired",
    firmware: "1",
    batteryPercent: null,
    signal: null,
    temperatureC: null,
    lastSeenMs: null,
    heardBy: null,
    health: { silent: false, batteryLow: false, tamperOpen: false, poorLink: false },
  };
}

const DEVICES = {
  1: device(1, "Hall siren", "siren"),
  2: device(2, "Garage gateway", "gateway"),
  3: device(3, "Landing siren", "siren"),
  4: device(4, "Shed gateway", "gateway"),
  5: device(5, "Front door", "sensor"),
};

/** Makes a successful reply as seen by the app's channels. */
const answer = <T>(body: T) => ({ ok: true, body, repeat: false }) as const;

let view: ReturnType<typeof clientScreen> | undefined;

/** Lets queued query notifications render before reading or disposing the screen. */
const flush = () => screenAct(() => Bun.sleep(5));

afterEach(async () => {
  if (view !== undefined) {
    await flush();
    await view.close();
    view = undefined;
  }
  setScreenFocus(true);
});

/** Mounts the production screen with scriptable hub responses and a request record. */
async function mount(
  status: WifiStatus,
  options: {
    readonly id?: number;
    readonly list?: boolean;
    readonly failStatus?: boolean;
    readonly importReply?: Promise<AnyOutcome>;
  } = {},
) {
  const world = await screenWorld({
    site: status.version === 0 ? SITE : SAVED_SITE,
    session: { hub: "fixture", boot: 1, client: 7, person: 2, kind: "phone" },
    devices: DEVICES,
  });
  let next = status;
  const calls: { readonly op: AppOpNameV2; readonly body: unknown }[] = [];
  const client: HubClient = {
    ...world.client,
    v2: {
      /** Answers status and import requests using the fake hub state. */
      async forward(op, body) {
        calls.push({ op, body });
        if (op === "site.wifiStatus" && options.failStatus !== true) return answer(next);
        if (op === "site.wifiFromHubComputer") {
          const result = await (options.importReply ?? answer(SAVED_SITE));
          if (result.ok) next = { ...next, hubComputer: { ...COMPUTER, sameAsSite: true } };
          return result;
        }
        return { ok: false, local: "offline" };
      },
      onNewEvent: () => () => undefined,
    },
    /** Keeps track of manual saves and replies with the newly saved network name. */
    request<N extends AppOpName>(op: N, body: AppOpBody<N>): Promise<RequestOutcome<N>> {
      calls.push({ op, body });
      if (op === "site.wifi") return Promise.resolve(answer(SAVED_SITE) as RequestOutcome<N>);
      return Promise.resolve({ ok: false, local: "offline" });
    },
  };

  const screen = clientScreen();
  view = screen;
  await screen.render(
    world.wrap(
      options.list === true
        ? createElement(DeviceList)
        : options.id === undefined
          ? createElement(WifiStep)
          : createElement(DeviceDetail, { id: options.id }),
      client,
    ),
  );
  await flush();
  return {
    screen,
    /** Reads the current screen text. */
    text: () => textOf(screen.html()),
    /** Looks up every body sent for an operation. */
    sent: (op: AppOpNameV2) => calls.filter((call) => call.op === op).map((call) => call.body),
    /** Sets the state the next Wi-Fi read will receive. */
    setStatus: (value: WifiStatus) => {
      next = value;
    },
  };
}

test.each<WifiStatus["hubComputer"]>([
  { ...COMPUTER, sameAsSite: true },
  { state: "cable" },
  { state: "none" },
  { state: "unknown" },
])("no suggestion when hub Wi-Fi does not differ (%j)", async (hubComputer) => {
  const page = await mount({ version: 1, hubComputer, devices: [] });
  expect(page.sent("site.wifiStatus")).toEqual([{}]);
  expect(page.text()).not.toContain(NETWORK_OFFER);
  expect(await page.screen.pressByTestId(USE_NETWORK)).toBe(false);
  expect(await page.screen.pressByTestId(USE_NAME)).toBe(false);
  expect(page.text()).not.toContain(DISCLOSURE);
});

test("a route gains focus again and reads the computer's changed connection", async () => {
  const page = await mount({ version: 1, hubComputer: { state: "cable" }, devices: [] });
  expect(page.text()).not.toContain(NETWORK_OFFER);
  await screenAct(() => {
    setScreenFocus(false);
  });
  page.setStatus({ version: 1, hubComputer: COMPUTER, devices: [] });
  expect(page.sent("site.wifiStatus")).toEqual([{}]);
  await screenAct(() => {
    setScreenFocus(true);
  });
  await flush();
  expect(page.sent("site.wifiStatus")).toEqual([{}, {}]);
  expect(page.text()).toContain(NETWORK_OFFER);
});

test("using the network confirms once, including two presses before a render", async () => {
  const reply = Promise.withResolvers<AnyOutcome>();
  const page = await mount(
    { version: 1, hubComputer: COMPUTER, devices: [] },
    { importReply: reply.promise },
  );
  expect(page.text()).toContain(NETWORK_OFFER);
  expect(page.sent("site.wifiFromHubComputer")).toEqual([]);
  expect(await page.screen.pressByTestId(USE_NETWORK, 2)).toBe(true);
  expect(page.sent("site.wifiFromHubComputer")).toEqual([{ name: NETWORK }]);
  expect(page.screen.html()).toMatch(/aria-busy="true"[^>]*data-testid="setup-wifi-use-network"/u);
  expect(await page.screen.pressByTestId(USE_NETWORK)).toBe(false);
  await screenAct(() => {
    reply.resolve(answer(SAVED_SITE));
  });
  await flush();
  expect(page.text()).toContain("Saved. Your devices switch over by themselves.");
  expect(page.sent("site.wifiStatus")).toEqual([{}, {}]);
  expect(page.text()).not.toContain(NETWORK_OFFER);
});

test("using the name fills the field and focuses the password without writing to the hub", async () => {
  const page = await mount({
    version: 0,
    hubComputer: { ...COMPUTER, canReadPassword: false },
    devices: [],
  });
  expect(page.text()).toContain(NETWORK_OFFER);
  expect(await page.screen.pressByTestId(USE_NAME)).toBe(true);
  expect(page.screen.valueOf("Network name")).toBe(NETWORK);
  expect(page.screen.focusedLabel()).toBe("Network password");
  expect(page.sent("site.wifiFromHubComputer")).toEqual([]);
  expect(page.sent("site.wifi")).toEqual([]);
});

test.each([
  [
    WIFI_FROM_HUB_COMPUTER_REFUSALS.networkChanged,
    "The hub computer has moved to another network. Check the name and try again.",
    true,
  ],
  [
    WIFI_FROM_HUB_COMPUTER_REFUSALS.noSavedPassword,
    "The hub computer has no saved password for this network. Type it below.",
    false,
  ],
  [
    WIFI_FROM_HUB_COMPUTER_REFUSALS.helperUnavailable,
    "The hub could not read the password from its computer. Type it below.",
    false,
  ],
  [
    WIFI_FROM_HUB_COMPUTER_REFUSALS.readFailed,
    "The hub could not read the password from its computer. Type it below.",
    false,
  ],
] as const)("refusal %j keeps manual entry usable", async (error, words, refreshes) => {
  const page = await mount(
    { version: 1, hubComputer: COMPUTER, devices: [] },
    { importReply: Promise.resolve({ ok: false, error }) },
  );
  expect(await page.screen.enter("Network name", NETWORK)).toBe(true);
  expect(await page.screen.enter("Network password", PASSWORD)).toBe(true);
  page.setStatus({ version: 1, hubComputer: { state: "cable" }, devices: [] });
  expect(await page.screen.pressByTestId(USE_NETWORK)).toBe(true);
  await flush();
  expect(page.text()).toContain(words);
  expect(page.sent("site.wifiStatus")).toEqual(refreshes ? [{}, {}] : [{}]);
  expect(page.screen.valueOf("Network name")).toBe(NETWORK);
  expect(page.screen.valueOf("Network password")).toBe(PASSWORD);
  expect(await page.screen.pressByTestId("setup-wifi-submit")).toBe(true);
  await flush();
  expect(page.sent("site.wifi")).toEqual([{ name: NETWORK, password: PASSWORD }]);
  expect(page.sent("site.wifiStatus")).toHaveLength(refreshes ? 3 : 2);
  expect(page.text()).toContain("Wi-Fi details saved.");
});

test("failed joins are visible while the device disclosure is closed", async () => {
  const page = await mount({ version: 2, hubComputer: { state: "cable" }, devices: DEVICE_STATE });
  expect(page.text()).toContain(WARNING);
  expect(page.text()).not.toContain("Has these details");
  expect(page.text()).not.toContain("Waiting to receive them");
  expect(page.text()).not.toContain("Not known yet");
  expect(page.screen.html()).toContain('aria-expanded="false"');
  expect(await page.screen.pressByTestId(TOGGLE_DEVICES)).toBe(true);
  expect(page.screen.html()).toContain('aria-expanded="true"');
  for (const line of [
    "Hall siren Has these details",
    "Garage gateway Waiting to receive them",
    "Landing siren Could not join",
    "Shed gateway Not known yet",
  ])
    expect(page.text()).toContain(line);
  expect(await page.screen.pressByTestId(TOGGLE_DEVICES)).toBe(true);
  expect(page.text()).not.toContain("Has these details");
  expect(page.text()).toContain(WARNING);
});

test("only the open disclosure schedules a read every 15 seconds", async () => {
  const wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  const intervals = spyOn(globalThis, "setInterval");
  const cleared = spyOn(globalThis, "clearInterval");
  try {
    const page = await mount({ version: 2, hubComputer: COMPUTER, devices: DEVICE_STATE });
    expect(intervals).not.toHaveBeenCalled();
    expect(await page.screen.pressByTestId(TOGGLE_DEVICES)).toBe(true);
    const scheduled = intervals.mock.calls.at(-1);
    expect(scheduled?.[1]).toBe(15_000);
    await screenAct(() => scheduled?.[0]());
    await flush();
    expect(page.sent("site.wifiStatus")).toEqual([{}, {}]);
    const timer = intervals.mock.results.at(-1)?.value;
    expect(await page.screen.pressByTestId(TOGGLE_DEVICES)).toBe(true);
    expect(cleared).toHaveBeenCalledWith(timer);
  } finally {
    intervals.mockRestore();
    cleared.mockRestore();
    environmentManager.setIsServer(() => wasServer);
  }
});

test("a zero Wi-Fi version hides the disclosure and failed joins", async () => {
  const page = await mount({ version: 0, hubComputer: { state: "none" }, devices: DEVICE_STATE });
  expect(page.sent("site.wifiStatus")).toEqual([{}]);
  expect(await page.screen.pressByTestId(TOGGLE_DEVICES)).toBe(false);
  expect(page.text()).not.toContain(WARNING);
});

test.each([false, true])("the Devices list reads Wi-Fi once (failed: %j)", async (failStatus) => {
  const page = await mount(
    { version: 2, hubComputer: { state: "cable" }, devices: DEVICE_STATE },
    { list: true, failStatus },
  );
  expect(page.sent("site.wifiStatus")).toEqual([{}]);
  expect(page.text()).toContain("Hall siren Siren, no battery reading No problems");
  expect(page.text()).toContain("Garage gateway Gateway, no battery reading No problems");
  expect(page.text()).toContain("Shed gateway Gateway, no battery reading No problems");
  expect(page.text()).toContain(
    `Landing siren Siren, no battery reading ${failStatus ? "No problems" : "Could not join the Wi-Fi"}`,
  );
});

test.each([
  [1, 2, "Wi-Fi: has the current details"],
  [2, 2, "Wi-Fi: waiting for the new details"],
  [3, 2, "Wi-Fi: could not join with the new details"],
  [4, 2, "Wi-Fi: not known yet"],
  [1, 0, undefined],
  [5, 2, undefined],
] as const)("Wi-Fi details for device %i with site version %i", async (id, version, row) => {
  const page = await mount(
    { version, hubComputer: { state: "cable" }, devices: DEVICE_STATE },
    { id },
  );
  expect(page.sent("site.wifiStatus")).toEqual(id === 5 ? [] : [{}]);
  expect(page.text()).toContain(
    `${DEVICES[id].name} ${id === 3 ? "Could not join the Wi-Fi" : "No problems"}`,
  );
  if (id === 3) expect(page.text()).not.toContain("No problems");
  if (row === undefined) expect(page.text()).not.toContain("Wi-Fi:");
  else expect(page.text()).toContain(row);
});
