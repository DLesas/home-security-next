/**
 * The sirens module's handler (hub-design.md section 2, module 12; section 8, "What the siren
 * should do, and commands", "Silence" and "Which gateway a packet goes through"; §7 "Siren
 * command", "Siren reports" and "Hub restart"). It handles the boot, the sirens added and removed,
 * accepted siren packets, `sirenIntent` from the alarm module, settings requests and site
 * switches, gateways coming and going, links closing, the outcomes of what it sent, a failed
 * commit, and its timers. It emits sends on Wi-Fi, `radioOut` for LoRa, its rows written now and
 * its records.
 */
import { ok } from "neverthrow";
import { MessageType, Role, SirenAction } from "@hsn/protocol";
import { reportedWifi, siteRow, wifiDetails, wifiUpdateNeeded } from "../site/view.ts";
import type { DeviceId } from "../model/ids.ts";
import type { Context, Handler } from "../model/handler.ts";
import type { DomainMessage, Internal } from "../model/messages.ts";
import { TxOutcome } from "../model/rows.ts";
import { onBoot, onDeviceAdded, onSettingsRequest, onSiteMove } from "./devices.ts";
import { after, type Changing, each, secondsUntil, then, txRecord, unchanged } from "./out.ts";
import { onHeardCopy, onSirenPacket, reportNowIfOwed } from "./reports.ts";
import { bestGateway, command, issue, recentSockets, resumePoints, transmit } from "./send.ts";
import type { SirensSlice } from "./state.ts";
import { onSirenTimer, settlePaths } from "./tick.ts";
import { withTimers } from "./timers.ts";
import { afterCommit, keyChangedDevice } from "../intake/view.ts";
import {
  keyChangesAtBoot,
  keyChangesOwed,
  onKeyChanged,
  onOldKeyPacket,
  onUpdateOffer,
  sendWaitingOffers,
} from "./updates.ts";

type Message<K extends DomainMessage["kind"]> = Extract<DomainMessage, { readonly kind: K }>;

/**
 * What the siren should do changed (section 8): sounding or testing for what is left, capped by
 * its longest sound, or off. The alarm module sends this only on a change, never for time running
 * out, so each change is one command.
 */
function onIntent(slice: SirensSlice, ctx: Context, intent: Message<"sirenIntent">): Changing {
  const { should, siren, cause } = intent;
  if (should.kind === "off") return command(slice, ctx, siren, SirenAction.Off, 0, cause);
  const seconds = secondsUntil(ctx.now.mono, should.until);
  if (seconds === 0) return unchanged(slice);
  const action = should.kind === "sound" ? SirenAction.SoundAlarm : SirenAction.Test;
  return command(slice, ctx, siren, action, seconds, cause);
}

/** A transmit result for a LoRa packet of this module: its `tx` row (section 6). */
function onRadioResult(slice: SirensSlice, ctx: Context, result: Message<"radioResult">): Changing {
  return recordOutcome(
    slice,
    ctx,
    result.ref,
    result.outcome,
    result.sentGatewayMicros,
    result.requestCounter,
    result.resultCounter,
  );
}

/**
 * A packet's outcome, for its `tx` row: a transmit result, or a send that did not leave (held back
 * by the send gate, or failed on its link). Repeats cover what did not go (section 4).
 */
function recordOutcome(
  slice: SirensSlice,
  ctx: Context,
  ref: Message<"radioResult">["ref"],
  outcome: TxOutcome,
  sentGatewayMicros: number | undefined,
  requestCounter: number | undefined,
  resultCounter: number | undefined,
): Changing {
  const packet = slice.sent.get(ref);
  if (packet === undefined) return unchanged(slice);
  const sent = new Map(slice.sent);
  sent.delete(ref);
  return txRecord(ctx, {
    deviceId: packet.siren,
    type: packet.type,
    counter: packet.counter,
    path: packet.path,
    gatewayId: packet.gateway ?? null,
    requestCounter: requestCounter ?? null,
    resultCounter: resultCounter ?? null,
    rate: packet.rate ?? null,
    power: packet.power ?? null,
    outcome,
    gwSentUs: sentGatewayMicros ?? null,
    body: packet.body,
  }).map((record) => ({
    slice: { ...slice, sent },
    out:
      outcome === TxOutcome.Sent && packet.type === MessageType.Removed
        ? [record, { kind: "removalSent", device: packet.siren }]
        : [record],
  }));
}

/** Schedules a known stale siren, or cancels its repeat once it reports the outcome. */
function scheduleWifi(
  slice: SirensSlice,
  ctx: Context,
  siren: DeviceId,
  changed: boolean,
): SirensSlice {
  const entry = slice.sirens.get(siren);
  if (entry === undefined || entry.removing) return slice;
  const needed = wifiUpdateNeeded(siteRow(ctx.view), ctx.view.site.wifiReports.get(siren));
  const wifiDetailsAt = needed
    ? changed
      ? ctx.now.mono
      : (entry.wifiDetailsAt ?? ctx.now.mono)
    : undefined;
  return wifiDetailsAt === entry.wifiDetailsAt
    ? slice
    : {
        ...slice,
        sirens: new Map(slice.sirens).set(siren, { ...entry, wifiDetailsAt }),
      };
}

/** Uses the settings retry pace and the siren's current paths once its command can be released. */
function sendWifiDue(slice: SirensSlice, ctx: Context): Changing {
  const now = ctx.now.mono;
  const due = [...slice.sirens].filter(
    ([, entry]) =>
      entry.wifiDetailsAt !== undefined &&
      entry.wifiDetailsAt <= now &&
      !entry.removing &&
      entry.inFlight?.purpose !== "sirenCommand",
  );
  if (due.length === 0) return unchanged(slice);
  const rules = ctx.deps.rules;
  const site = siteRow(ctx.view);
  return each(
    slice,
    due.map(([siren]) => siren),
    (current, siren) => {
      const entry = current.sirens.get(siren);
      if (entry === undefined) return unchanged(current);
      const message = wifiUpdateNeeded(site, ctx.view.site.wifiReports.get(siren))
        ? wifiDetails(site)
        : undefined;
      const next = {
        ...current,
        sirens: new Map(current.sirens).set(siren, {
          ...entry,
          wifiDetailsAt:
            message === undefined ? undefined : after(now, rules.siteMove.sirenSettingsRepeatMs),
        }),
      };
      if (
        message === undefined ||
        (recentSockets(entry, now, rules.sirens.wifiSocketWindowMs).length === 0 &&
          bestGateway(current, entry, now, rules.sirens.bestGatewayWindowMs) === undefined)
      )
        return unchanged(next);
      return issue(next, ctx, siren, { purpose: "wifiDetails", message }, undefined);
    },
  );
}

function route(slice: SirensSlice, message: Internal, ctx: Context): Changing {
  switch (message.kind) {
    case "boot":
      return onBoot(slice, ctx, message).map((booted) => ({
        slice: keyChangesAtBoot(booted.slice, message.snapshot),
        out: booted.out,
      }));
    case "deviceAdded":
      return onDeviceAdded(slice, ctx, message);
    case "deviceRemoving":
      return issue(slice, ctx, message.device, { purpose: "removal" }, undefined);
    case "removingPacket": {
      const entry = slice.sirens.get(message.device);
      const arrival = message.arrival;
      if (!entry?.removing || arrival.path !== "wifi") return unchanged(slice);
      const sockets = new Map(entry.paths.sockets).set(arrival.link, ctx.now.mono);
      const updated = { ...entry, paths: { ...entry.paths, sockets } };
      const next = { ...slice, sirens: new Map(slice.sirens).set(message.device, updated) };
      return entry.paths.sockets.has(arrival.link)
        ? unchanged(next)
        : transmit(next, ctx, message.device, { wifi: true, lora: false });
    }
    case "deviceRemoved": {
      if (ctx.view.registry.removals.has(message.device)) return unchanged(slice);
      const left = slice.sirens.get(message.device);
      if (left === undefined) return unchanged(slice);
      const sirens = new Map(slice.sirens);
      sirens.delete(message.device);
      const retiredVersions = new Map(slice.retiredVersions).set(
        message.device,
        left.settings.version,
      );
      return unchanged({ ...slice, sirens, retiredVersions });
    }
    case "accepted":
      return message.role !== Role.Siren
        ? unchanged(slice)
        : onSirenPacket(slice, ctx, message).map((heard) =>
            message.newest && reportedWifi(message) !== undefined
              ? { ...heard, slice: scheduleWifi(heard.slice, ctx, message.device, false) }
              : heard,
          );
    case "rejected":
      return message.copy === undefined
        ? unchanged(slice)
        : unchanged(onHeardCopy(slice, ctx, message.copy));
    case "sirenIntent":
      return onIntent(slice, ctx, message);
    case "sirenSettingsRequest":
      return onSettingsRequest(slice, ctx, message);
    case "answer":
      if (message.siteWifiChanged !== true) return unchanged(slice);
      return unchanged(
        [...slice.sirens.keys()].reduce(
          (current, siren) => scheduleWifi(current, ctx, siren, true),
          slice,
        ),
      );
    case "siteMove":
      return onSiteMove(slice, ctx, message);
    case "gatewayUp": {
      const next = { ...slice, gateways: new Set(slice.gateways).add(message.gateway) };
      // A siren waiting for a path after the start is asked to report (section 7, step 4), or,
      // after a restore, given its Key change in place of that (D141).
      return then(
        each(next, [...next.sirens.keys()], (s, siren) => reportNowIfOwed(s, ctx, siren)),
        (s) => keyChangesOwed(s, ctx),
      );
    }
    case "gatewayDown": {
      if (!slice.gateways.has(message.gateway)) return unchanged(slice);
      const gateways = new Set(slice.gateways);
      gateways.delete(message.gateway);
      return unchanged({ ...slice, gateways });
    }
    case "linkClosed": {
      const closed = [...slice.sirens].filter(([, entry]) => entry.paths.sockets.has(message.link));
      if (closed.length === 0) return unchanged(slice);
      const sirens = new Map(slice.sirens);
      for (const [siren, entry] of closed) {
        const sockets = new Map(entry.paths.sockets);
        sockets.delete(message.link);
        sirens.set(siren, { ...entry, paths: { ...entry.paths, sockets } });
      }
      return unchanged({ ...slice, sirens });
    }
    case "radioResult":
      return onRadioResult(slice, ctx, message);
    case "sendFailed":
      return recordOutcome(
        slice,
        ctx,
        message.ref,
        message.error === "notDurable" ? TxOutcome.HeldBack : TxOutcome.SendFailed,
        undefined,
        undefined,
        undefined,
      );
    case "commit": {
      // A failed commit may have lost a resume point: every key's is written again (section 4).
      const keys = afterCommit(slice.keys, message.outcome);
      const next = keys === slice.keys ? slice : { ...slice, keys };
      return message.outcome.kind === "failed"
        ? ok({ slice: next, out: resumePoints(next) })
        : unchanged(next);
    }
    case "updateOffer":
      return onUpdateOffer(slice, ctx, message);
    case "oldKeyPacket":
      return message.role === Role.Siren ? onOldKeyPacket(slice, ctx, message) : unchanged(slice);
    case "auditRecord": {
      const switched = keyChangedDevice(message);
      return switched === undefined ? unchanged(slice) : onKeyChanged(slice, ctx, switched);
    }
    case "timer":
      return message.key.module === "sirens"
        ? onSirenTimer(slice, ctx, message.key)
        : unchanged(slice);
    default:
      return unchanged(slice);
  }
}

/**
 * The sirens module's handler (section 2, module 12). After a change, the path rules it made due
 * are decided at once (`settlePaths`), so no deadline is left at or before now, and the timers are
 * made again from the sirens.
 */
export const handleSirens: Handler<"sirens"> = (slice, message, ctx) =>
  then(
    then(route(slice, message, ctx), (routed) =>
      routed === slice &&
      !(
        message.kind === "timer" &&
        message.key.module === "sirens" &&
        message.key.kind === "wifiDetailsRepeat"
      )
        ? unchanged(routed)
        : sendWifiDue(routed, ctx),
    ),
    (routed) => sendWaitingOffers(routed, ctx),
  ).andThen((changed) =>
    changed.slice === slice
      ? ok(changed)
      : then(ok(changed), (current) => settlePaths(current, ctx)).map((settled) => ({
          slice: withTimers(settled.slice, ctx.deps.rules),
          out: settled.out,
        })),
  );
