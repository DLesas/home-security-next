/** D151's in-memory observation and notice rule for the hub computer's Wi-Fi. */
import { ok } from "neverthrow";
import type { HostNetwork } from "../model/events.ts";
import type { CommandResult } from "../model/control.ts";
import type { Context, Handled } from "../model/handler.ts";
import type { HubState } from "../model/state.ts";
import { type Mono, monoAfterMs } from "../model/time.ts";
import type { TimerKeyOf } from "../model/timers.ts";
import { hubEventRecord, sameBytes } from "../registry/view.ts";
import type { SiteSlice } from "./state.ts";

export const HUB_NETWORK_CHANGED = "hub_network_changed";
export const HOST_NETWORK_TIMER = {
  module: "site",
  kind: "hostNetworkChanged",
} as const satisfies TimerKeyOf<"site">;
const NETWORK_CHANGE_MS = 5 * 60_000;

export interface HostWifiWatch {
  readonly network: HostNetwork | undefined;
  readonly seenSite: boolean;
  readonly notified: readonly Uint8Array[];
}

export const EMPTY_HOST_WIFI: HostWifiWatch = { network: undefined, seenSite: false, notified: [] };

/** Whether the latest observation matches the site's configured name byte for byte. */
function onSiteNetwork(network: HostNetwork | undefined, siteName: Uint8Array): boolean {
  return network?.kind === "wifi" && siteName.length > 0 && sameBytes(network.name, siteName);
}

/** Retires the candidate and prior notices when the site gets new credentials. */
export function resetHostWatch(slice: SiteSlice): SiteSlice {
  const { network } = slice.hostWifi;
  return {
    ...slice,
    hostWifi: { network, seenSite: onSiteNetwork(network, slice.row.wifiName), notified: [] },
    timers: slice.timers.filter(({ key }) => key.kind !== HOST_NETWORK_TIMER.kind),
  };
}

/** Starts a five-minute deadline only for a previously unreported departure by Wi-Fi. */
export function observeHostNetwork(slice: SiteSlice, network: HostNetwork, now: Mono): SiteSlice {
  const previous = slice.hostWifi;
  const matches = onSiteNetwork(network, slice.row.wifiName);
  const hostWifi = { ...previous, network, seenSite: previous.seenSite || matches };
  if (
    network.kind === "wifi" &&
    previous.network?.kind === "wifi" &&
    sameBytes(network.name, previous.network.name)
  )
    return { ...slice, hostWifi };

  const timers = slice.timers.filter(({ key }) => key.kind !== HOST_NETWORK_TIMER.kind);
  if (
    network.kind === "wifi" &&
    hostWifi.seenSite &&
    !matches &&
    !hostWifi.notified.some((name) => sameBytes(name, network.name))
  )
    timers.push({ key: HOST_NETWORK_TIMER, at: monoAfterMs(now, NETWORK_CHANGE_MS) });
  return { ...slice, hostWifi, timers };
}

/** Records the settled departure with only the new name's byte length in the audit detail. */
export function hostNetworkChanged(slice: SiteSlice, ctx: Context) {
  const { hostWifi } = slice;
  const { network } = hostWifi;
  const timers = slice.timers.filter(({ key }) => key.kind !== HOST_NETWORK_TIMER.kind);
  if (network?.kind !== "wifi")
    return ok<Handled<"site">>({ slice: { ...slice, timers }, out: [] });
  return hubEventRecord(ctx, {
    code: HUB_NETWORK_CHANGED,
    level: "warning",
    origin: "core/site",
    message: "The hub computer changed Wi-Fi network",
    detail: JSON.stringify({ nameLength: network.name.length }),
  }).map((record): Handled<"site"> => ({
    slice: {
      ...slice,
      timers,
      hostWifi: { ...hostWifi, notified: [...hostWifi.notified, network.name] },
    },
    out: [record],
  }));
}

/** Formats the last observation for replies that show the hub computer's connection. */
export function hostNetworkShown(
  view: HubState,
): Extract<CommandResult, { kind: "siteShow" }>["thisComputer"] {
  const { network } = view.site.hostWifi;
  return network?.kind === "wifi"
    ? { kind: "wifi", name: new TextDecoder("utf-8", { ignoreBOM: true }).decode(network.name) }
    : network;
}
