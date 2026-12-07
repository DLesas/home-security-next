import { describe, expect, test } from "bun:test";
import { createHubClient } from "../src/hub/client";
import { type ClientKeyPair, reserveSeq, type StoredClient } from "../src/platform/client-key";
import { indexedDbRecordStore, makeClientKey, staticKeyOf } from "../src/platform/keys.web";
import { fakeIndexedDb } from "./support/safe/fake-indexed-db";
import { manualTimers } from "./support/timers";

/** The link metadata around a key made for this test. */
function record(key: ClientKeyPair): StoredClient {
  return {
    key,
    hub: { identity: "hub", staticKey: new Uint8Array(32), client: 1, person: null },
    lastSeq: 5,
  };
}

/** Reports the kind on disk without comparing or printing key material. */
function diskForm(value: unknown): string {
  const key = (value as { key?: { privateKey?: unknown } } | undefined)?.key?.privateKey;
  if (key instanceof CryptoKey) return key.algorithm.name;
  const wrapped = key as
    { wrappingKey?: CryptoKey; iv?: Uint8Array; wrapped?: Uint8Array } | undefined;
  return wrapped?.wrappingKey?.algorithm.name === "AES-GCM" &&
    !wrapped.wrappingKey.extractable &&
    wrapped.iv?.length === 12 &&
    wrapped.wrapped?.length === 64
    ? "wrapped"
    : "invalid";
}

describe("the browser's IndexedDB record", () => {
  test("Safari's getter failure selects the wrapped form and the reloaded key still derives bits", async () => {
    const fake = fakeIndexedDb();
    fake.mode = "safari";
    const store = indexedDbRecordStore(fake.factory);
    const made = await store.makeClientKey();
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((await store.write(record(made.value))).ok).toBe(true);
    expect(fake.cloneErrors).toBe(1);
    expect([...fake.values.keys()]).toEqual(["hub"]);
    expect(diskForm(fake.values.get("hub"))).toBe("wrapped");

    const read = await indexedDbRecordStore(fake.factory).read();
    expect(read.ok && read.value !== undefined).toBe(true);
    if (!read.ok || read.value === undefined) return;
    expect(read.value.key.privateKey.extractable).toBe(false);
    expect(read.value.key.publicKey.length).toBe(32);
    const peer = await makeClientKey();
    expect(peer.ok).toBe(true);
    if (!peer.ok) return;
    const left = await staticKeyOf(read.value.key).dh(peer.value.publicKey);
    const right = await staticKeyOf(peer.value).dh(read.value.key.publicKey);
    expect(left.length).toBe(32);
    expect(left.every((byte, i) => byte === right[i])).toBe(true);
  });

  test("fresh stores can reserve distinct sequence numbers and write the same wrapped form", async () => {
    const fake = fakeIndexedDb();
    fake.mode = "safari";
    const store = indexedDbRecordStore(fake.factory);
    const made = await store.makeClientKey();
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((await store.write(record(made.value))).ok).toBe(true);

    const a = indexedDbRecordStore(fake.factory);
    const b = indexedDbRecordStore(fake.factory);
    expect(await Promise.all([reserveSeq(a), reserveSeq(b)])).toEqual([6, 7]);
    expect(diskForm(fake.values.get("hub"))).toBe("wrapped");
    const read = await b.read();
    expect(read.ok && read.value?.lastSeq).toBe(7);
    if (!read.ok || read.value === undefined) return;
    expect((await a.write(read.value)).ok).toBe(true);
    expect(diskForm(fake.values.get("hub"))).toBe("wrapped");
    expect(fake.probeWrites).toBe(2);
    expect((await b.makeClientKey()).ok).toBe(true);
    expect(fake.probeWrites).toBe(2);
  });

  test("normal storage keeps the original direct form", async () => {
    const fake = fakeIndexedDb();
    const store = indexedDbRecordStore(fake.factory);
    const made = await store.makeClientKey();
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((await store.write(record(made.value))).ok).toBe(true);
    expect(diskForm(fake.values.get("hub"))).toBe("X25519");
    expect(await reserveSeq(indexedDbRecordStore(fake.factory))).toBe(6);
    expect(diskForm(fake.values.get("hub"))).toBe("X25519");
    expect(fake.probeWrites).toBe(1);
    expect([...fake.values.keys()]).toEqual(["hub"]);
  });

  test("an unreadable old record asks for a new link", async () => {
    const fake = fakeIndexedDb();
    const store = indexedDbRecordStore(fake.factory);
    const legacy = await makeClientKey();
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect((await store.write(record(legacy.value))).ok).toBe(true);
    fake.mode = "safari";
    expect(await store.read()).toEqual({ ok: true, value: undefined });
    expect(await reserveSeq(store)).toBeUndefined();
    const made = await store.makeClientKey();
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((await store.write(record(made.value))).ok).toBe(true);
    expect(diskForm(fake.values.get("hub"))).toBe("wrapped");
  });

  test("if neither form is readable, linking stops before connecting to the hub", async () => {
    const fake = fakeIndexedDb();
    fake.mode = "unreadable";
    const records = indexedDbRecordStore(fake.factory);
    let connections = 0;
    const client = createHubClient({
      connect: () => {
        connections += 1;
        return Promise.resolve(undefined);
      },
      records,
      timers: manualTimers(),
      app: "0.1.0",
    });
    await client.link(
      { kind: "secret", secret: new Uint8Array(32), identity: undefined },
      "console",
      { name: "Hub computer", kind: "web" },
    );
    expect(client.local.getState().link).toEqual({
      kind: "failed",
      from: "console",
      failure: "noStorage",
    });
    expect(connections).toBe(0);
    expect(fake.cloneErrors).toBe(2);
    expect(fake.values.size).toBe(0);
  });

  test("a throwing getter is reported as a failed read or update", async () => {
    const fake = fakeIndexedDb();
    fake.mode = "error";
    const records = indexedDbRecordStore(fake.factory);
    expect(await records.read()).toEqual({ ok: false, fault: "failed" });
    expect(await records.update((value) => value)).toEqual({ ok: false, fault: "failed" });
  });
});
