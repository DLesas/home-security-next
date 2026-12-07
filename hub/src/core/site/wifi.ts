/** Site Wi-Fi observations and audit records for D151. */
import { MessageType, type MessageOf, Role } from "@hsn/protocol";
import type { AppOpReplyV2 } from "@hsn/protocol/app";
import type { Context } from "../model/handler.ts";
import type { DeviceId } from "../model/ids.ts";
import type { Internal } from "../model/messages.ts";
import type { SiteRow } from "../model/rows.ts";
import type { HubState } from "../model/state.ts";
import { hubEventRecord, isWorking, registeredDevices, sameBytes } from "../registry/view.ts";
import { hostNetworkShown } from "./host-wifi.ts";

type WifiDetails = MessageOf<typeof MessageType.WifiDetails>;
type Accepted = Extract<Internal, { kind: "accepted" }>;

/** The fields a device last reported, where an absent field means unknown. */
export type WifiReport = Partial<NonNullable<MessageOf<typeof MessageType.Hello>["wifi"]>>;

export const WIFI_NOT_JOINED = "wifi_not_joined";

/** The wire version is zero precisely when there are no details to send. */
export function siteWifiVersion(site: SiteRow): number {
  return site.wifiName.length === 0 ? 0 : site.wifiVersion;
}

type WifiStatus = AppOpReplyV2<"site.wifiStatus">;

/** Describes the newest report, using stored failures until the device confirms the version. */
function wifiDeviceState(
  report: WifiReport | undefined,
  version: number,
  failed: boolean,
): WifiStatus["devices"][number]["state"] {
  if (report?.held === version) return "current";
  if (version !== 0 && (report?.notJoined === version || failed)) return "notJoined";
  if (report?.held !== undefined || report?.notJoined !== undefined) return "waiting";
  return "unknown";
}

/** Builds the v2 status from the host observation and each paired siren and gateway. */
export function siteWifiStatus(view: HubState): WifiStatus {
  const { row, wifiReports, hostWifi } = view.site;
  const version = siteWifiVersion(row);
  const observed = hostNetworkShown(view);
  const network = hostWifi.network;
  const hubComputer: WifiStatus["hubComputer"] =
    observed?.kind === "wifi" && network?.kind === "wifi"
      ? {
          state: "wifi",
          name: observed.name,
          sameAsSite: sameBytes(network.name, row.wifiName),
          canReadPassword: view.site.canReadHostWifi,
        }
      : { state: network?.kind === "cable" || network?.kind === "none" ? network.kind : "unknown" };
  const failed = new Set<number>();
  const bytes = row.wifiFailedDevices;
  const ids = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 4 <= ids.byteLength; offset += 4) {
    failed.add(ids.getUint32(offset, true));
  }
  const devices = registeredDevices(view)
    .filter((row) => isWorking(row.state) && (row.role === Role.Siren || row.role === Role.Gateway))
    .map(({ id }) => ({
      id,
      state: wifiDeviceState(wifiReports.get(id), version, failed.has(id)),
    }));
  return { version, hubComputer, devices };
}

/** Whether a device with a known version can use the current details. */
export function wifiUpdateNeeded(site: SiteRow, report: WifiReport | undefined): boolean {
  const version = siteWifiVersion(site);
  return (
    version !== 0 &&
    report?.held !== undefined &&
    report.held !== version &&
    report.notJoined !== version
  );
}

/** Supplies the site credentials to the existing packet sealers. */
export function wifiDetails(site: SiteRow): WifiDetails | undefined {
  const version = siteWifiVersion(site);
  return version === 0
    ? undefined
    : {
        type: MessageType.WifiDetails,
        version,
        name: site.wifiName,
        password: site.wifiPassword,
      };
}

/** Reads only the Wi-Fi fields that were present on the wire. */
export function reportedWifi(packet: Accepted): WifiReport | undefined {
  const { message } = packet;
  switch (message.type) {
    case MessageType.Started: {
      const held = message.image?.wifiVersion;
      return held === undefined ? undefined : { held };
    }
    case MessageType.UpdateQuery:
      return packet.role === Role.Sensor && message.wifiVersion !== undefined
        ? { held: message.wifiVersion }
        : undefined;
    case MessageType.SirenReport:
    case MessageType.Hello:
      return message.wifi;
    default:
      return undefined;
  }
}

/** Records a Wi-Fi decision with its device and version as the only values. */
export function wifiRecord(
  ctx: Context,
  code: "wifi_details_sent" | "wifi_version_held" | typeof WIFI_NOT_JOINED,
  device: DeviceId,
  version: number,
) {
  const message = {
    wifi_details_sent: "Sent Wi-Fi details",
    wifi_version_held: "Device reported the current Wi-Fi version",
    wifi_not_joined: "Device could not join the new Wi-Fi",
  }[code];
  return hubEventRecord(ctx, {
    code,
    level: code === WIFI_NOT_JOINED ? "warning" : "info",
    origin: "core/site",
    message,
    detail: JSON.stringify({ device, version }),
  });
}
