/** Pure parsers for the host tools. A failed read carries only a fixed diagnostic. */
import type { HostNetwork } from "../../core/model/events.ts";

export type Wifi = Extract<HostNetwork, { kind: "wifi" }> & {
  readonly windowsProfile?: string;
  readonly windowsInterface?: string;
};
export type NetworkRead =
  | Wifi
  | Exclude<HostNetwork, { kind: "wifi" }>
  | { readonly kind: "unknown"; readonly why: string };

/** Classifies security names used by the three tools and their WPA variants. */
function security(value: string): Wifi["security"] {
  if (/enterprise|entreprise|empresa|unternehm|802[.-]?1x|eap/u.test(value)) return "enterprise";
  if (/personal|personnel|personalizada|privat|psk|sae/u.test(value)) return "personal";
  if (/^(?:--|none|open|offen|ouvert|abiert[oa]|keine?)$/u.test(value)) return "open";
  return "unknown";
}

/** Encodes a tool's name as bytes without trimming meaningful spaces. */
function wifi(name: string, band: Wifi["band"], auth: Wifi["security"]): NetworkRead {
  if (
    name.length === 0 ||
    /^(?:<redacted>|<hidden>|\ufffd)$/u.test(name) ||
    name.includes("\ufffd")
  )
    return { kind: "unknown", why: "the system hid or could not decode the Wi-Fi name" };
  return { kind: "wifi", name: new TextEncoder().encode(name), band, security: auth };
}

/** Extracts colon-labelled lines, consuming at most the tool's one separator space. */
function labelled(output: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    const field = /^\s*([^:]+?)\s*: ?(.*)$/u.exec(line);
    if (field?.[1] !== undefined && field[2] !== undefined)
      result.set(field[1].toLowerCase(), field[2]);
  }
  return result;
}

/** Finds the first supported localised label in a Windows interface block. */
function field(fields: ReadonlyMap<string, string>, labels: readonly string[]): string | undefined {
  return labels.map((label) => fields.get(label)).find((value) => value !== undefined);
}

/** Reads a Windows interface's explicit band or its unambiguous older radio/channel fallback. */
function windowsBand(fields: ReadonlyMap<string, string>): Wifi["band"] {
  const value = field(fields, ["band", "bande", "banda", "frequenzband"]);
  const ghz = /^(2[.,]4|5|6)\s*ghz$/iu.exec(value?.trim() ?? "")?.[1];
  if (ghz === "2.4" || ghz === "2,4") return "2.4";
  if (ghz === "5" || ghz === "6") return ghz;
  const radio = field(fields, ["radio type", "funktyp", "type de radio", "tipo de radio"]);
  const channel = Number(field(fields, ["channel", "kanal", "canal"]));
  return /802\.11(?:a|b|g|n|ac)$/u.test(radio?.trim() ?? "") ? olderChannel(channel) : "unknown";
}

/** Distinguishes a reported Wi-Fi connection from a disconnected WLAN and its wired fallback. */
export function parseWindows(output: string, wired = false): NetworkRead {
  const states: string[] = [];
  for (const block of output.split(/\r?\n[\t ]*\r?\n/u)) {
    const fields = labelled(block);
    const name = fields.get("ssid");
    if (name !== undefined) {
      const auth = field(fields, [
        "authentication",
        "authentifizierung",
        "authentification",
        "autenticación",
      ]);
      const network = wifi(name, windowsBand(fields), security(auth?.trim().toLowerCase() ?? ""));
      const profile = field(fields, ["profile", "profil", "perfil"]);
      const adapter = field(fields, ["name", "nom", "nombre"]);
      return network.kind === "wifi"
        ? {
            ...network,
            ...(profile ? { windowsProfile: profile } : {}),
            ...(adapter ? { windowsInterface: adapter } : {}),
          }
        : network;
    }
    const state = field(fields, ["state", "status", "état", "estado"]);
    if (state !== undefined) states.push(state.trim().toLowerCase());
  }
  if (
    (states.length > 0 &&
      states.every((state) =>
        /^(?:disconnected|nicht verbunden|déconnecté|desconectado)$/u.test(state),
      )) ||
    /(?:no wireless interface|keine drahtlosschnittstelle|aucune interface sans fil|no hay ninguna interfaz inalámbrica)/iu.test(
      output,
    )
  )
    return { kind: wired ? "cable" : "none" };
  return { kind: "unknown", why: "Windows did not report a readable Wi-Fi connection" };
}

/** Reads the single named profile's clear-key field from supported Windows locales. */
export function parseWindowsPassword(output: string): string | undefined {
  const matches = [
    ...output.matchAll(
      /^\s*(?:Key Content|Schlüsselinhalt|Contenu de la clé|Contenido de la clave)\s*: (.+)$/gimu,
    ),
  ];
  return matches.length === 1 ? matches[0]?.[1] : undefined;
}

/** Reads NetworkManager's terse fields, decoding its escaped colon and backslash. */
function nmFields(line: string): readonly string[] {
  return [...line.matchAll(/((?:\\.|[^:\\])*):?/gu)].map((match) =>
    (match[1] ?? "").replace(/\\([:\\])/gu, "$1"),
  );
}

/** Infers a band from channels on radios known to use only 2.4 GHz or 5 GHz. */
function olderChannel(channel: number): Wifi["band"] {
  if (channel >= 1 && channel <= 14) return "2.4";
  if (channel >= 32 && channel <= 177) return "5";
  return "unknown";
}

/** Uses frequency when given because channels 1 through 233 also occur in the 6 GHz band. */
function frequencyBand(frequency: string | undefined): Wifi["band"] {
  const mhz = Number(frequency?.split(/\s/u)[0]);
  if (mhz >= 2400 && mhz < 2500) return "2.4";
  if (mhz >= 4900 && mhz < 5925) return "5";
  if (mhz >= 5925 && mhz <= 7125) return "6";
  return "unknown";
}

/** Uses the active NetworkManager Wi-Fi row, or checks its Ethernet device status. */
export function parseLinux(output: string, devices: string): NetworkRead {
  for (const line of output.split(/\r?\n/u)) {
    const [active, name, channel, auth, frequency] = nmFields(line);
    if (active !== "yes") continue;
    if (name === undefined || name === "--" || channel === undefined || auth === undefined)
      return { kind: "unknown", why: "NetworkManager did not report the active Wi-Fi name" };
    const band = frequencyBand(frequency);
    // NetworkManager appends an explicit 802.1X or EAP flag to enterprise security.
    const mode = auth.trim().toLowerCase();
    const authType =
      mode === "" ? "open" : /^(?:wpa[123](?: |$))+$/u.test(mode) ? "personal" : security(mode);
    return wifi(name, band, authType);
  }
  const states = devices.split(/\r?\n/u).map(nmFields);
  if (states.some(([type, state]) => type === "wifi" && state === "connected"))
    return { kind: "unknown", why: "NetworkManager did not report the active Wi-Fi name" };
  return {
    kind: states.some(([type, state]) => type === "ethernet" && state === "connected")
      ? "cable"
      : "none",
  };
}

/** Reads the link status from one macOS hardware interface's ifconfig output. */
export function macLink(output: string): "active" | "inactive" | undefined {
  const status = labelled(output).get("status")?.trim();
  return status === "active" || status === "inactive" ? status : undefined;
}

/** Reads Apple's Wi-Fi summary and the link state of the physical interfaces. */
export function parseMac(
  wireless: string,
  wifiLink: ReturnType<typeof macLink>,
  wired: readonly ReturnType<typeof macLink>[],
): NetworkRead {
  const fields = labelled(wireless);
  const link = fields.get("linkstatusactive")?.trim();
  const name = fields.get("ssid");
  if (link === "TRUE" || wifiLink === "active") {
    if (name === undefined) return { kind: "unknown", why: "macOS hid the Wi-Fi name" };
    const channel = fields.get("channel")?.trim() ?? "";
    const band = /^(2\.4|5|6)ghz/iu.exec(channel)?.[1];
    return wifi(
      name,
      band === "2.4" || band === "5" || band === "6" ? band : "unknown",
      security(fields.get("security")?.trim().toLowerCase() ?? ""),
    );
  }
  if (link !== "FALSE" && wifiLink !== "inactive")
    return { kind: "unknown", why: "macOS did not report the Wi-Fi link state" };
  if (wired.includes("active")) return { kind: "cable" };
  if (wired.includes(undefined))
    return { kind: "unknown", why: "macOS did not report the wired link state" };
  return { kind: "none" };
}

/** Gets the hardware interface names from `networksetup`, excluding virtual bridges. */
export function macPorts(output: string): { wifi: string | undefined; wired: readonly string[] } {
  const ports = [...output.matchAll(/^Hardware Port: ([^\r\n]+)\r?\nDevice: (en\d+)\s*$/gmu)];
  const wireless = /^(?:Wi-Fi|AirPort)$/u;
  return {
    wifi: ports.find((port) => wireless.test(port[1] ?? ""))?.[2],
    wired: ports.flatMap((port) =>
      port[2] !== undefined && !wireless.test(port[1] ?? "") ? [port[2]] : [],
    ),
  };
}
