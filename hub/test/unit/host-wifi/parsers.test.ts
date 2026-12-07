import { expect, test } from "bun:test";
import { err, ok } from "neverthrow";
import { readHostNetwork } from "../../../src/shell/host-wifi/index.ts";
import {
  macLink,
  macPorts,
  parseLinux,
  parseMac,
  parseWindows,
  type NetworkRead,
  type Wifi,
} from "../../../src/shell/host-wifi/parsers.ts";

/** Checks a synthetic name as bytes together with its band and authentication. */
function expectWifi(
  read: NetworkRead,
  name: string,
  band: Wifi["band"],
  security: Wifi["security"],
  windows: Pick<Wifi, "windowsInterface" | "windowsProfile"> = {},
): void {
  expect(read).toEqual({
    kind: "wifi",
    name: new TextEncoder().encode(name),
    band,
    security,
    ...windows,
  });
}

const WIN_CONNECTED = [
  "There is 1 interface on the system:",
  "",
  "    Name                   : Wi-Fi",
  "    State                  : connected",
  "    SSID                   : Test Café 2",
  "    BSSID                  : 12:34:56:78:9a:bc",
  "    Band                   : 6 GHz",
  "    Channel                : 5",
  "    Authentication         : WPA3-Personal",
  "    Profile                : Profile Label",
].join("\r\n");
const WIN_DOWN = "    Name : Wi-Fi\r\n    State : disconnected\r\n";
const WIN_PROFILE = { windowsInterface: "Wi-Fi", windowsProfile: "Profile Label" };

test("Windows reads SSID, explicit band and security from a connected interface", () => {
  expectWifi(parseWindows(WIN_CONNECTED), "Test Café 2", "6", "personal", WIN_PROFILE);
});

test("Windows preserves spaces and recognises enterprise security with German labels", () => {
  const german = [
    "    Name : WLAN",
    "    Status : Verbunden",
    "    SSID :  Test Prüflabor ",
    "    Frequenzband : 2,4 GHz",
    "    Kanal : 6",
    "    Authentifizierung : WPA2-Enterprise",
  ].join("\n");
  expectWifi(parseWindows(german), " Test Prüflabor ", "2.4", "enterprise", {
    windowsInterface: "WLAN",
  });
});

test("Windows uses the older 5 GHz radio/channel pair when band is absent", () => {
  const older = WIN_CONNECTED.replace(
    "    Band                   : 6 GHz",
    "    Radio type : 802.11ac",
  ).replace("Channel                : 5", "Channel                : 36");
  expectWifi(parseWindows(older), "Test Café 2", "5", "personal", WIN_PROFILE);
});

test("Windows distinguishes a disconnected radio from an active cable", () => {
  expect(parseWindows(WIN_DOWN)).toEqual({ kind: "none" });
  expect(parseWindows(WIN_DOWN, true)).toEqual({ kind: "cable" });
});

test("Windows treats a hidden name or location denial as unknown", () => {
  expect(parseWindows("WLAN information requires location permission.", true).kind).toBe("unknown");
  expect(parseWindows(WIN_CONNECTED.replace("Test Café 2", "<redacted>")).kind).toBe("unknown");
});

test("NetworkManager selects the active row and unescapes its Wi-Fi name", () => {
  const scan = "no:Another network:36:WPA2:5180 MHz\nyes: Test Café\\:West\\\\1 :5:WPA3:5975 MHz\n";
  expectWifi(parseLinux(scan, "wifi:connected\n"), " Test Café:West\\1 ", "6", "personal");
});

test("NetworkManager identifies 802.1X and open networks", () => {
  expectWifi(parseLinux("yes:Lab net:11:WPA2 802.1X:2462 MHz", ""), "Lab net", "2.4", "enterprise");
  expectWifi(parseLinux("yes:Lab net:1:--:2412 MHz", ""), "Lab net", "2.4", "open");
});

test("NetworkManager distinguishes Ethernet, no connection and hidden Wi-Fi", () => {
  const scan = "no:Test café:36:WPA2:5180 MHz\n";
  expect(parseLinux(scan, "wifi:disconnected\nethernet:connected\n")).toEqual({ kind: "cable" });
  expect(parseLinux(scan, "wifi:disconnected\nethernet:disconnected\n")).toEqual({ kind: "none" });
  expect(parseLinux(scan, "wifi:connected\nethernet:connected\n").kind).toBe("unknown");
});

const MAC_UP =
  "LinkStatusActive : TRUE\nSSID : Test Café 5\nChannel : 5GHz/36\nSecurity : WPA2 Personal\n";
const MAC_DOWN = "LinkStatusActive : FALSE\n";

test("macOS reads hardware port names and the active Wi-Fi summary", () => {
  const ports =
    "Hardware Port: Wi-Fi\nDevice: en7\nEthernet Address: omitted\n\nHardware Port: Ethernet\nDevice: en3\n\nHardware Port: Thunderbolt Bridge\nDevice: bridge0\n";
  expect(macPorts(ports)).toEqual({ wifi: "en7", wired: ["en3"] });
  expectWifi(parseMac(MAC_UP, undefined, []), "Test Café 5", "5", "personal");
  expectWifi(
    parseMac(MAC_UP.replace("WPA2 Personal", "WPA2 Enterprise"), undefined, []),
    "Test Café 5",
    "5",
    "enterprise",
  );
});

test("macOS distinguishes no link, cable, and active Wi-Fi with a hidden name", () => {
  expect(parseMac(MAC_DOWN, undefined, [macLink("status: inactive")])).toEqual({ kind: "none" });
  expect(parseMac(MAC_DOWN, undefined, [macLink("status: active")])).toEqual({ kind: "cable" });
  expect(parseMac("", macLink("status: active"), []).kind).toBe("unknown");
  expect(parseMac(MAC_UP.replace("Test Café 5", "<redacted>"), undefined, []).kind).toBe("unknown");
});

test("the network reader passes separate bounded arguments to the OS tool", async () => {
  const calls: { argv: string[]; timeout: number | undefined }[] = [];
  const read = await readHostNetwork("win32", {
    run: (argv, timeout) => {
      calls.push({ argv, timeout });
      return Promise.resolve(ok(WIN_DOWN));
    },
    windowsNetsh: () => "C:\\Windows\\System32\\netsh.exe",
    windowsLink: () => "cable",
  });
  expect(calls).toEqual([
    { argv: ["C:\\Windows\\System32\\netsh.exe", "wlan", "show", "interfaces"], timeout: 5000 },
  ]);
  expect(read).toEqual({ kind: "cable" });
});

test("the reader turns a tool failure into a fixed diagnostic", async () => {
  const read = await readHostNetwork("darwin", {
    run: () => Promise.resolve(err("toolFailed")),
    windowsNetsh: () => undefined,
    windowsLink: () => undefined,
  });
  expect(read).toEqual({ kind: "unknown", why: "the computer's network could not be read" });
});

test("macOS uses link status when a disconnected radio has no IP configuration", async () => {
  const calls: string[][] = [];
  const read = await readHostNetwork("darwin", {
    run: (argv, timeout) => {
      expect(timeout).toBe(5000);
      calls.push(argv);
      if (argv[0] === "/usr/sbin/networksetup")
        return Promise.resolve(
          ok("Hardware Port: Wi-Fi\nDevice: en0\n\nHardware Port: Ethernet\nDevice: en1\n"),
        );
      if (argv[0] === "/usr/sbin/ipconfig") return Promise.resolve(err("toolFailed"));
      return Promise.resolve(ok(argv[1] === "en1" ? "status: active" : "status: inactive"));
    },
    windowsNetsh: () => undefined,
    windowsLink: () => undefined,
  });
  expect(read).toEqual({ kind: "cable" });
  expect(calls).toContainEqual(["/sbin/ifconfig", "en1"]);
});

test("Windows can identify a wired-only computer without a WLAN service", async () => {
  const tools = {
    run: () => Promise.resolve(err("toolFailed" as const)),
    windowsNetsh: () => "test-netsh",
  };
  expect(await readHostNetwork("win32", { ...tools, windowsLink: () => "cable" })).toEqual({
    kind: "cable",
  });
  expect((await readHostNetwork("win32", { ...tools, windowsLink: () => "wifi" })).kind).toBe(
    "unknown",
  );
});
