/** Wi-Fi details (0x86) and the versions reported by sirens and gateways (D151). */
import { checked, lengthPrefixedBytes, u8 } from "../codec/field.ts";
import { layout, struct } from "../codec/layout.ts";
/** Wi-Fi field lengths in bytes (sections 6 and 9). */
export const MAX_WIFI_NAME_BYTES = 32;
export const MAX_WIFI_PASSWORD_BYTES = 64;

/** The site's nonempty Wi-Fi name and password, kept as bytes on the wire. */
export const wifiDetailsLayout = layout([
  ["version", checked(u8, (version) => version !== 0, "badValue")],
  [
    "name",
    checked(lengthPrefixedBytes(MAX_WIFI_NAME_BYTES), (name) => name.length > 0, "badLength"),
  ],
  ["password", lengthPrefixedBytes(MAX_WIFI_PASSWORD_BYTES)],
]);

/** The version held and the version whose trial failed, each 0 when none. */
export const wifiVersions = struct(
  layout([
    ["held", u8],
    ["notJoined", u8],
  ]),
);
