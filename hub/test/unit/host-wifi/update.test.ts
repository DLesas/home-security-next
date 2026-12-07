/** Drives the real core with fixture Wi-Fi answers, without querying the system. */
import { expect, test } from "bun:test";
import { WIFI_FROM_HUB_COMPUTER_REFUSALS } from "@hsn/protocol/app";
import type { HostWifiRead, HostWifiReadResult } from "../../../src/core/model/events.ts";
import { framesTo, PhoneHub, replyTo } from "../app/support/phone-hub.ts";
import { ANNA_PHONE } from "../people/support/hub.ts";

const OP = { op: "site.wifiFromHubComputer", body: { name: "Example-Net" } } as const;
const bytes = new TextEncoder();

test("one explicit write commits once, answers retries and keeps credentials out of replies and audit", () => {
  const hub = new PhoneHub().boot();
  hub.input({ kind: "hostWifiHelperReady", ready: true });
  const conn = hub.connect(ANNA_PHONE);
  const first = hub.request(conn, ANNA_PHONE, OP);
  const jobs = first.effects.filter((effect) => effect.kind === "hostWifiRead");
  expect(jobs.map((job) => job.name)).toEqual([OP.body.name]);
  expect(framesTo(first.effects, conn)).toEqual([]);
  const retry = hub.connect(ANNA_PHONE);
  const repeated = hub.request(retry, ANNA_PHONE, OP, { seq: first.seq ?? 0 });
  expect(repeated.effects.some((effect) => effect.kind === "hostWifiRead")).toBe(false);
  expect(framesTo(repeated.effects, retry)).toEqual([]);
  const job = jobs[0];
  if (job === undefined) return;
  const credentials = {
    ok: true,
    name: bytes.encode(OP.body.name),
    password: bytes.encode("fixture-password"),
  } as const satisfies HostWifiRead;
  const result: HostWifiReadResult = { ok: true, credentials: () => credentials };
  const effects = hub.input({ kind: "siteWifiFromHostRead", request: job.request, result });
  expect(replyTo(effects, conn)).toMatchObject({ ok: true, body: { wifiName: OP.body.name } });
  expect(replyTo(effects, retry)).toMatchObject({ ok: true, repeat: true });
  expect(hub.state.site.row.wifiVersion).toBe(2);
  expect(hub.state.site.row.wifiPassword).toEqual(credentials.password);
  const outputs = JSON.stringify(
    effects.filter((effect) => effect.kind === "record" || effect.kind === "appSend"),
  );
  expect(outputs).not.toContain("fixture-password");
  const records = effects.flatMap((effect) =>
    effect.kind === "record" && effect.record.kind === "command" ? [effect.record.row] : [],
  );
  expect(records).toMatchObject([{ kind: OP.op, args: '{"name":"***"}', outcome: "ok" }]);
  const next = hub.request(conn, ANNA_PHONE, OP);
  const again = next.effects.find((effect) => effect.kind === "hostWifiRead");
  expect(again).toBeDefined();
  if (again === undefined) return;
  const settled = hub.input({ kind: "siteWifiFromHostRead", request: again.request, result });
  expect(replyTo(settled, conn).ok).toBe(true);
  expect(settled.some((effect) => effect.kind === "write" && effect.op.table === "site")).toBe(
    false,
  );
  expect(hub.state.site.row.wifiVersion).toBe(2);
});

test.each(["networkChanged", "helperUnavailable", "noSavedPassword", "readFailed"] as const)(
  "the hub refuses %s without changing the site's credentials",
  (reason) => {
    const hub = new PhoneHub().boot();
    hub.input({ kind: "hostWifiHelperReady", ready: true });
    const conn = hub.connect(ANNA_PHONE);
    const effects = hub.request(conn, ANNA_PHONE, OP).effects;
    const job = effects.find((effect) => effect.kind === "hostWifiRead");
    expect(job).toBeDefined();
    if (job === undefined) return;
    const before = hub.state.site.row;
    const settled = hub.input({
      kind: "siteWifiFromHostRead",
      request: job.request,
      result: { ok: false, reason },
    });
    expect(replyTo(settled, conn)).toMatchObject({
      ok: false,
      error: WIFI_FROM_HUB_COMPUTER_REFUSALS[reason],
    });
    expect(hub.state.site.row).toBe(before);
  },
);
