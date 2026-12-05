/**
 * `hsn`'s readable output (hub-design.md section 9): one block per command result, and one line
 * per audit record, its packet bodies decoded with `@hsn/protocol`. Everything the hub or a
 * device wrote (names, messages, log texts) is printed with its control characters escaped, so
 * no text can steer the terminal.
 */
import { concatBytes, decodeMessage, fromHex, MessageType, toHex } from "@hsn/protocol";
import { eventAtOf } from "@hsn/protocol/records";
import { Result } from "neverthrow";
import type { CommandResult, ControlError, RecordJson } from "../src/control-protocol/index.ts";

const CHANNEL_MHZ = ["868.1", "868.3", "868.5"] as const;
const PATHS = ["LoRa", "Wi-Fi", "USB"] as const;
const LAST_C0 = 0x1f;
const DEL = 0x7f;
const LAST_C1 = 0x9f;

/**
 * The bidirectional controls, which can make text read as other text (m2-design.md section 7,
 * "Names", refuses the embeddings, overrides and isolates in names): the hub's text never carries
 * them to the terminal. Also the marks LRM, RLM and ALM, which steer the same way.
 */
const BIDI: ReadonlySet<number> = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** Whether a character may steer a terminal: C0, DEL, C1, or a bidirectional control. */
export function steers(code: number): boolean {
  return code <= LAST_C0 || (code >= DEL && code <= LAST_C1) || BIDI.has(code);
}

/** Text from the hub with every character that could steer a terminal shown as \xNN or \uNNNN. */
export function printable(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += !steers(code)
      ? char
      : code <= 0xff
        ? `\\x${code.toString(16).padStart(2, "0")}`
        : `\\u${code.toString(16).padStart(4, "0")}`;
  }
  return out;
}

/**
 * The last guard, on every line `hsn` writes, whatever made it (main.ts wraps its output with
 * it): every character that could steer a terminal becomes `\uNNNN`. That is also how JSON writes
 * a character inside a string, and such characters can only be inside strings, so a JSON line
 * stays JSON with the same values; text already through `printable` holds none, so it is unchanged.
 */
export function terminalSafe(line: string): string {
  let out = "";
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    out += steers(code) ? `\\u${code.toString(16).padStart(4, "0")}` : char;
  }
  return out;
}

const safeFromHex = Result.fromThrowable(fromHex, () => undefined);
const utf8 = new TextDecoder("utf-8", { fatal: false });

function names(list: readonly string[]): string {
  return list.length === 0 ? "none" : list.map(printable).join(", ");
}

function time(ms: number | null): string {
  return ms === null ? "never" : new Date(ms).toISOString();
}

const WALL_MS_BYTES = 8;
const MAX_DATE_MS = 8_640_000_000_000_000;

/** Reads one wall timestamp, or null when the bound is unavailable. */
function readDoorBound(bytes: Uint8Array): number | null {
  const ms = eventAtOf(bytes);
  return ms === undefined || ms === 0 || ms > MAX_DATE_MS ? null : ms;
}

/** Prints the known endpoints even when they do not form a usable opening window. */
function missedDoorWindow(detail: string | null): string {
  const bytes = detail === null ? undefined : safeFromHex(detail).unwrapOr(undefined);
  if (bytes?.length !== 2 * WALL_MS_BYTES) return " opening window unknown";
  const from = readDoorBound(bytes.subarray(0, WALL_MS_BYTES));
  const to = readDoorBound(bytes.subarray(WALL_MS_BYTES));
  if (from !== null && to !== null && from <= to)
    return ` opening window ${time(from)} to ${time(to)}`;
  return ` opening window unknown (A: ${from === null ? "unknown" : time(from)}, B: ${to === null ? "unknown" : time(to)})`;
}

function channelText(channel: number | null): string {
  return channel === null ? "not chosen" : `${CHANNEL_MHZ[channel] ?? channel} MHz`;
}

function hex32(value: number): string {
  return `0x${value.toString(16).padStart(8, "0")}`;
}

/** Rows as aligned columns. */
function table(head: readonly string[], rows: readonly (readonly string[])[]): readonly string[] {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(head), ...rows.map(line)];
}

function activity(
  a: { readonly kind: string; readonly secondsLeft: number | null } | null,
): string {
  if (a === null) return "unknown";
  return a.secondsLeft === null ? a.kind : `${a.kind} (${a.secondsLeft} s left)`;
}

/** Shows local network status and the migration command only for a named mismatch. */
function thisComputerLines(
  result: Extract<CommandResult, { kind: "siteShow" }>,
): readonly string[] {
  const network = result.thisComputer;
  switch (network?.kind) {
    case "wifi": {
      const lines = [`THIS COMPUTER  Wi-Fi "${printable(network.name)}"`];
      const site = result.site.wifiName;
      if (site !== null && site !== network.name)
        lines.push(
          `The site's Wi-Fi is "${printable(site)}". Run hsn site wifi --from-this-computer to use this computer's network.`,
        );
      return lines;
    }
    case "cable":
      return ["THIS COMPUTER  on a cable"];
    case "none":
      return ["THIS COMPUTER  not on a network"];
    default:
      return ["THIS COMPUTER  not known"];
  }
}

/** The lines `hsn` prints for a command that worked. */
export function formatResult(result: CommandResult): readonly string[] {
  switch (result.kind) {
    case "status":
      return [
        `alarm: ${result.alarm === null ? "none" : `since ${time(result.alarm.startedMs)}, set off by ${names(result.alarm.triggers)}, sounding ${names(result.alarm.sirens)}`}`,
        "",
        ...table(
          ["SENSOR", "ARMED", "DOOR", "CONTACT", "COUNTDOWN"],
          result.sensors.map((s) => [
            printable(s.name),
            s.arm,
            s.door,
            s.silent ? "silent" : "ok",
            s.countdownSecondsLeft === null ? "-" : `${s.countdownSecondsLeft} s`,
          ]),
        ),
        "",
        ...table(
          ["SIREN", "SHOULD", "COMMANDED", "REPORTED", "WI-FI", "LORA"],
          result.sirens.map((s) => [
            printable(s.name),
            activity(s.should),
            activity(s.commanded),
            activity(s.reported),
            s.wifi,
            s.lora,
          ]),
        ),
        "",
        ...table(
          ["GATEWAY", "SESSION", "LINK", "LAST STATUS", "NOISE", "BASELINE"],
          result.gateways.map((g) => [
            printable(g.name),
            g.session ? "yes" : "no",
            g.link === null ? "-" : printable(g.link),
            time(g.lastStatusMs),
            g.noiseMedianDbm === null ? "-" : `${g.noiseMedianDbm} dBm`,
            g.baselineDbm === null ? "-" : `${g.baselineDbm.toFixed(1)} dBm`,
          ]),
        ),
        "",
        `last commit: ${time(result.lastCommitMs)}, ${result.stagedItems} items staged`,
        `database: ${result.databaseBytes === null ? "-" : `${(result.databaseBytes / 1024 / 1024).toFixed(1)} MB in use`}${result.historyShortened ? "; history is being shortened to stay within the disk limit" : ""}`,
        // The loop's longest turn since the last `hsn status` (section 3's limit per turn).
        `longest turn: ${result.longestTurnMs.toFixed(1)} ms since the last status`,
      ];
    case "arm":
      return [
        `armed: ${names(result.armed)}`,
        ...(result.waitsForDoorToClose.length === 0
          ? []
          : [`armed, waiting for the door to close: ${names(result.waitsForDoorToClose)}`]),
      ];
    case "disarm":
      return [
        `disarmed: ${names(result.disarmed)}`,
        ...(result.countdownsCancelled.length === 0
          ? []
          : [`countdowns cancelled: ${names(result.countdownsCancelled)}`]),
        ...(result.alarmEnded ? ["the alarm ended"] : []),
      ];
    case "devices":
      return result.devices.length === 0
        ? ["no devices"]
        : table(
            ["NAME", "ROLE", "STATE", "ADDRESS", "FIRMWARE", "LAST SEEN"],
            result.devices.map((d) => [
              printable(d.name),
              d.role,
              d.state,
              hex32(d.address),
              d.firmware ?? "-",
              time(d.lastSeenMs),
            ]),
          );
    case "deviceShow": {
      const d = result.device;
      return [
        `${printable(d.name)}: ${d.role}, ${d.state}`,
        `address: ${hex32(d.address)}`,
        `firmware: ${d.firmware ?? "unknown"}`,
        `last seen: ${time(d.lastSeenMs)}`,
        ...(result.settings === null
          ? []
          : Object.entries(result.settings)
              .filter(([key]) => key !== "role")
              .map(([key, value]) => `${key}: ${String(value)}`)),
        ...(result.reading === null ? [] : [`latest reading: ${result.reading}`]),
      ];
    }
    case "usbList":
      return result.ports.length === 0
        ? ["no USB boards"]
        : table(
            ["PORT", "ROLE", "CHIP", "FIRMWARE", "PAIRED", "BUILD"],
            result.ports.map((p) => {
              const i = p.identity;
              if (i === null) return [printable(p.port), "-", "-", "-", "no Identity yet", "-"];
              return [
                printable(p.port),
                ["none", "sensor", "siren", "gateway"][i.role] ?? `role ${i.role}`,
                i.chipId,
                i.firmware,
                !i.paired
                  ? "no"
                  : i.ours
                    ? "to this hub"
                    : `to another hub (${i.hubIdentity ?? "?"})`,
                i.development ? "development" : "release",
              ];
            }),
          );
    case "usbAdd":
      return [
        `added ${printable(result.name)}: ${result.role}, device ${result.device}, address ${hex32(result.address)}, chip ${result.chip}; it restarts, and is contacted at its first packet`,
      ];
    case "usbErase":
      return [`Erase sent to ${printable(result.port)}; the board restarts unpaired`];
    case "deviceRename":
      return [`renamed to ${printable(result.name)}`];
    case "deviceRemove":
      return [
        result.heartbeatSeconds === undefined
          ? `removing ${printable(result.name)}: it is being told now`
          : `removing ${printable(result.name)}: it is told at its next report, within about ${result.heartbeatSeconds / 60} minutes; if it is out of range, reset it with its button`,
      ];
    case "sensorSet":
    case "gatewaySet":
    case "sirenSet":
      return [`${printable(result.name)}: settings version ${result.version}`];
    case "sirenTest":
      return [`${printable(result.name)}: testing for ${result.seconds} s`];
    case "siteShow":
    case "siteSet": {
      const s = result.site;
      return [
        `channel: ${channelText(s.channel)}`,
        `rate: DR${s.rate}`,
        `entry countdown: ${s.countdownS} s`,
        `automatic stop: ${s.autoStopS} s`,
        `Wi-Fi: ${s.wifiName === null ? "not set" : printable(s.wifiName)}`,
        `powers: replies ${s.replyPowerDbm} dBm, sirens ${s.sirenPowerDbm} dBm`,
        ...(result.kind === "siteShow" ? thisComputerLines(result) : []),
      ];
    }
    case "siteSurvey":
      return [
        `quietest: ${channelText(result.channel)}`,
        ...result.noise.map((n) => `  ${channelText(n.channel)}: ${n.medianDbm.toFixed(1)} dBm`),
      ];
    case "siteChange":
      return [
        `announcing ${channelText(result.channel)}, DR${result.rate} to ${result.sensors} sensors`,
      ];
    case "siteChangeStatus": {
      const m = result.move;
      if (m === null) return ["no site move has been made"];
      return [
        `move ${m.id}: ${m.stage}${m.forced ? " (forced)" : ""}, to ${channelText(m.channel)}, DR${m.rate}`,
        m.stage === "announcing"
          ? `confirmed: ${m.confirmed} of ${m.total}`
          : `followed: ${m.followed} of ${m.total}`,
        ...m.waiting.map((w) => `  waiting for ${printable(w.name)} since ${time(w.sinceMs)}`),
        ...(m.graceEndsMs === null ? [] : [`silence grace ends ${time(m.graceEndsMs)}`]),
      ];
    }
    case "siteChangeCancel":
      return [`cancelled; ${result.sensors} sensors clear the next settings at their next reply`];
    case "siteChangeForce":
      return result.switched
        ? [`switched; left behind, to be paired again: ${names(result.leftBehind)}`]
        : [
            `a forced switch would leave behind, to be paired again: ${names(result.leftBehind)}`,
            "run `hsn site change force --yes` to switch",
          ];
    case "siteWifi":
      return ["the site's Wi-Fi details are set"];
    case "log":
      return result.records.map(formatRecord);
    case "op":
      return [JSON.stringify(result.body)];
    case "consoleToken":
      // Its address is a link secret: `hsn open` opens it and never prints it (main.ts).
      return [
        `a console link was made; it works once, within ${Math.round(result.expiresInMs / 1000)} s`,
      ];
    case "fileChunk":
      return [];
    // The lockstep hub's alone: `hsn` never sends it.
    case "benchRestore":
      return [];
    case "consoleTokenWait":
      return [result.used ? "the console token was used" : "the console token expired unused"];
  }
}

/** The lines `hsn` prints, on standard error, for a command the hub refused. */
export function formatError(error: ControlError): readonly string[] {
  return [
    `hsn: ${printable(error.message)}`,
    ...(error.names === undefined ? [] : [`  ${names(error.names)}`]),
  ];
}

const TYPE_NAMES: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(MessageType).map(([name, type]) => [type, name]),
);

/** A decoded packet body's fields, with bytes as hex. */
function body(type: number, hex: string): string {
  const bytes = safeFromHex(hex);
  if (bytes.isErr()) return hex;
  const decoded = decodeMessage(concatBytes(new Uint8Array([type]), bytes.value));
  if (!decoded.ok) return `${hex} (${decoded.error.code})`;
  const fields: Record<string, unknown> = { ...decoded.value };
  delete fields.type;
  return printable(
    JSON.stringify(fields, (_key, value: unknown) =>
      value instanceof Uint8Array ? toHex(value) : value,
    ),
  );
}

/** One audit record as one line. */
export function formatRecord(record: RecordJson): string {
  switch (record.kind) {
    case "rx":
    case "tx": {
      const r = record.row;
      const path = PATHS[r.path] ?? `path ${r.path}`;
      return `${time(r.atMs)} ${record.kind} device ${r.deviceId} ${TYPE_NAMES[r.type] ?? `type ${r.type}`} #${r.counter} ${path} ${body(r.type, r.body)}`;
    }
    case "decision": {
      const r = record.row;
      const window = r.kind === "door_changes_missed" ? missedDoorWindow(r.detail) : "";
      return `${time(r.atMs)} decision ${printable(r.kind)}${r.deviceId === null ? "" : ` device ${r.deviceId}`}${r.value === null ? "" : ` value ${r.value}`}${window}`;
    }
    case "deviceLog": {
      const r = record.row;
      const text = safeFromHex(r.text);
      return `${time(r.atMs)} log device ${r.deviceId} level ${r.level} code ${r.code}: ${printable(text.isOk() ? utf8.decode(text.value) : r.text)}${r.repeatOf === null ? "" : ` (repeat of #${r.repeatOf})`}`;
    }
    case "hubEvent": {
      const r = record.row;
      return `${time(r.atMs)} ${r.level} ${printable(r.origin)} ${printable(r.code)}: ${printable(r.message)}`;
    }
    case "command": {
      const r = record.row;
      return `${time(r.atMs)} command ${printable(r.kind)} by ${printable(r.actor)}: ${printable(r.outcome)}`;
    }
    case "reject": {
      const r = record.row;
      return `${time(r.minute * 60_000)} rejected ${r.count} × ${printable(r.reason)} via ${printable(r.via)}`;
    }
    case "notification": {
      const r = record.row;
      return `${time(r.atMs)} notification ${printable(r.kind)} (${printable(r.category)}${r.critical ? ", critical" : ""})${r.deviceId === null ? "" : ` device ${r.deviceId}`}`;
    }
    case "notificationRead": {
      const r = record.row;
      return `${time(r.atMs)} notification #${r.notificationSeq} read by client ${r.clientId}`;
    }
  }
}
