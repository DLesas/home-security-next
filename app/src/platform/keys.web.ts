/**
 * The browser's key and record (m2-design.md section 8, `keys.web.ts`; spike K1), the web build's
 * side of `keys.ts`.
 *
 * - The app uses a non-extractable X25519 private key for Diffie-Hellman through `deriveBits`.
 * - IndexedDB keeps the private key directly if it can read it back. Otherwise it keeps the key
 *   encrypted with a non-extractable AES-GCM key and unwraps it when loading the record.
 * - The record also keeps the linked hub and the last `seq`. Each update is one transaction and
 *   commits before a request can use its new sequence number.
 */
import type { StaticKey } from "@hsn/protocol/app";
import type {
  ClientKeyPair,
  ClientKeys,
  KeyFault,
  RecordStore,
  Stored,
  StoredClient,
} from "./client-key";
import {
  openRecordDb,
  type OnSuccess,
  runRecordTransaction,
  tryCrypto,
} from "./safe/browser-record.web";
import type { Outcome } from "./split";

/** The browser's private half: a non-extractable X25519 Web Crypto key. */
export type PlatformSecret = CryptoKey;

const DATABASE = "hsn-app";
const VERSION = 1;
const STORE = "client";
const KEY = "hub";
const X25519 = { name: "X25519" };
const AES_GCM = "AES-GCM";
const NO_STORAGE = { ok: false, fault: "noStorage" } as const;
const FAILED = { ok: false, fault: "failed" } as const;
const NO_RECORD = { ok: true, value: undefined } as const;

interface WrappedPrivate {
  readonly wrapped: Uint8Array;
  readonly iv: Uint8Array;
  readonly wrappingKey: CryptoKey;
}

type DiskPrivate = CryptoKey | WrappedPrivate;
type StorageForm = Outcome<"direct" | "wrapped", KeyFault>;
const wrappedKeys = new WeakMap<CryptoKey, WrappedPrivate>();
const storageChecks = new WeakMap<IDBFactory, Promise<StorageForm>>();

/** Web Crypto's `subtle`, which a page that is not a secure context does not have. */
export function webSubtle(): SubtleCrypto | undefined {
  return (globalThis as { readonly crypto?: { readonly subtle?: SubtleCrypto } }).crypto?.subtle;
}

/** Generates an X25519 pair with the requested extractability. */
async function makePair(
  subtle: SubtleCrypto,
  extractable: boolean,
): Promise<Outcome<CryptoKeyPair, KeyFault>> {
  const made = await tryCrypto(() => subtle.generateKey(X25519, extractable, ["deriveBits"]));
  if (made === undefined) return { ok: false, fault: "noWebCrypto" };
  if (!("privateKey" in made)) return FAILED;
  if (made.privateKey.extractable !== extractable) return { ok: false, fault: "extractable" };
  return { ok: true, value: made };
}

/** Exports and checks the raw public half. */
async function publicBytes(subtle: SubtleCrypto, key: CryptoKey): Promise<Uint8Array | undefined> {
  const raw = await tryCrypto(() => subtle.exportKey("raw", key));
  return raw?.byteLength === 32 ? new Uint8Array(raw) : undefined;
}

/** Makes a non-extractable client key for a store that can keep the key directly. */
export async function makeClientKey(
  subtle: SubtleCrypto | undefined = webSubtle(),
): Promise<Outcome<ClientKeyPair, KeyFault>> {
  if (subtle === undefined) return { ok: false, fault: "noWebCrypto" };
  const made = await makePair(subtle, false);
  if (!made.ok) return made;
  const publicKey = await publicBytes(subtle, made.value.publicKey);
  return publicKey === undefined
    ? FAILED
    : { ok: true, value: { privateKey: made.value.privateKey, publicKey } };
}

/** Wraps a fresh X25519 private key without exporting its plaintext bytes to the app. */
async function makeWrappedKey(
  subtle: SubtleCrypto,
): Promise<Outcome<ClientKeyPair<WrappedPrivate>, KeyFault>> {
  const made = await makePair(subtle, true);
  if (!made.ok) return made;
  const publicKey = await publicBytes(subtle, made.value.publicKey);
  if (publicKey === undefined) return FAILED;
  const privateKey = await tryCrypto(async () => {
    const wrappingKey = await subtle.generateKey({ name: AES_GCM, length: 256 }, false, [
      "wrapKey",
      "unwrapKey",
    ]);
    if (wrappingKey.extractable) return undefined;
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await subtle.wrapKey("pkcs8", made.value.privateKey, wrappingKey, {
      name: AES_GCM,
      iv,
    });
    return { wrapped: new Uint8Array(wrapped), iv, wrappingKey };
  });
  return privateKey === undefined ? FAILED : { ok: true, value: { privateKey, publicKey } };
}

/**
 * The key as the Noise code's `StaticKey`: its Diffie-Hellman through `deriveBits`. A low-order
 * public key makes Web Crypto refuse, which the Noise code takes as an all-zero result.
 */
export function staticKeyOf(
  pair: ClientKeyPair,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): StaticKey {
  return {
    publicKey: pair.publicKey,
    dh: async (theirPublic) => {
      const theirs = await subtle.importKey(
        "raw",
        theirPublic.slice(),
        { name: "X25519" },
        true,
        [],
      );
      const bits = await subtle.deriveBits(
        { name: "X25519", public: theirs },
        pair.privateKey,
        256,
      );
      return new Uint8Array(bits);
    },
  };
}

/** Checks that the key can be used for the app's X25519 operations. */
function isDirect(value: unknown): value is CryptoKey {
  return (
    typeof CryptoKey !== "undefined" &&
    value instanceof CryptoKey &&
    value.type === "private" &&
    value.algorithm.name === X25519.name &&
    !value.extractable &&
    value.usages.includes("deriveBits")
  );
}

/** Checks the fields the wrapped key needs to be opened. */
function isWrapped(value: unknown): value is WrappedPrivate {
  if (typeof value !== "object" || value === null || typeof CryptoKey === "undefined") return false;
  const key = value as Partial<WrappedPrivate>;
  return (
    key.wrapped instanceof Uint8Array &&
    key.iv instanceof Uint8Array &&
    key.iv.length === 12 &&
    key.wrappingKey instanceof CryptoKey &&
    key.wrappingKey.algorithm.name === AES_GCM &&
    !key.wrappingKey.extractable &&
    key.wrappingKey.usages.includes("unwrapKey")
  );
}

/** Unwraps a key for use and remembers its encrypted form for subsequent writes. */
function unwrap(subtle: SubtleCrypto, data: WrappedPrivate): Promise<CryptoKey | undefined> {
  return tryCrypto(async () => {
    const key = await subtle.unwrapKey(
      "pkcs8",
      data.wrapped.slice(),
      data.wrappingKey,
      { name: AES_GCM, iv: data.iv.slice() },
      X25519,
      false,
      ["deriveBits"],
    );
    if (!isDirect(key)) return undefined;
    wrappedKeys.set(key, data);
    return key;
  });
}

/** Checks the fields shared by both disk forms and by records already in IndexedDB. */
function isDiskRecord(value: unknown): value is StoredClient<DiskPrivate> {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<StoredClient<DiskPrivate>>;
  return (
    typeof record.lastSeq === "number" &&
    typeof record.hub?.identity === "string" &&
    record.hub.staticKey instanceof Uint8Array &&
    record.key?.publicKey instanceof Uint8Array &&
    record.key.publicKey.length === 32 &&
    (isDirect(record.key.privateKey) || isWrapped(record.key.privateKey))
  );
}

/** Replaces only the private half, keeping the rest of the record as it was. */
function withPrivate<T>(record: StoredClient<DiskPrivate>, privateKey: T): StoredClient<T> {
  return { ...record, key: { ...record.key, privateKey } };
}

/** Serializes the record in the same form as its private key was made or read. */
function onDisk(record: StoredClient): StoredClient<DiskPrivate> {
  return withPrivate(record, wrappedKeys.get(record.key.privateKey) ?? record.key.privateKey);
}

/** Runs a transaction against the client store. */
function run<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  body: Parameters<typeof runRecordTransaction<T>>[3],
) {
  return runRecordTransaction<T>(database, STORE, mode, body);
}

/** Commits a test key, reads it back in a new transaction, and removes it. */
async function roundTrip(
  database: IDBDatabase,
  probe: string,
  privateKey: DiskPrivate,
): Promise<unknown> {
  const written = await run(database, "readwrite", (store, done, onSuccess) => {
    onSuccess(store.put(privateKey, probe), done);
  });
  if (!written.ok) return undefined;
  const read = await run<unknown>(database, "readonly", (store, done, onSuccess) => {
    onSuccess(store.get(probe), done);
  });
  const removed = await run(database, "readwrite", (store, done, onSuccess) => {
    onSuccess(store.delete(probe), done);
  });
  return read.ok && removed.ok ? read.value : undefined;
}

/** Checks which form can survive IndexedDB before a link uses the browser's real key. */
async function probeStorage(database: IDBDatabase, subtle: SubtleCrypto): Promise<StorageForm> {
  const disposable = await makePair(subtle, false);
  if (!disposable.ok) return disposable;
  const probe = `probe-${globalThis.crypto.randomUUID()}`;
  const direct = await roundTrip(database, probe, disposable.value.privateKey);
  if (isDirect(direct)) return { ok: true, value: "direct" };

  const made = await makeWrappedKey(subtle);
  if (!made.ok) return NO_STORAGE;
  const wrapped = await roundTrip(database, probe, made.value.privateKey);
  return isWrapped(wrapped) && (await unwrap(subtle, wrapped)) !== undefined
    ? { ok: true, value: "wrapped" }
    : NO_STORAGE;
}

/** Keeps a read-write transaction active during unwrap so its update still uses the locked record. */
function afterUnwrap(
  store: IDBObjectStore,
  onSuccess: OnSuccess,
  privateKey: Promise<CryptoKey | undefined>,
  consume: (key: CryptoKey | undefined) => void,
): void {
  let result: { key: CryptoKey | undefined } | undefined;
  void privateKey.then((key) => {
    result = { key };
  });
  /** The next request runs the update in an active IndexedDB callback. */
  const resume = () => {
    if (result === undefined) onSuccess(store.getKey(KEY), resume);
    else consume(result.key);
  };
  resume();
}

/** Makes the IndexedDB store and its key maker, which checks this same database before linking. */
export function indexedDbRecordStore(
  factory: IDBFactory | undefined = (globalThis as { readonly indexedDB?: IDBFactory }).indexedDB,
  subtle = webSubtle(),
): RecordStore & Pick<ClientKeys<PlatformSecret>, "makeClientKey"> {
  let database: Promise<Stored<IDBDatabase>> | undefined;
  /** Opens the database once for this store. */
  const db = () =>
    (database ??=
      factory === undefined
        ? Promise.resolve({ ok: false, fault: "unavailable" })
        : openRecordDb(factory, DATABASE, VERSION, STORE));

  return {
    makeClientKey: async () => {
      if (subtle === undefined) return { ok: false, fault: "noWebCrypto" };
      if (factory === undefined) return NO_STORAGE;
      const opened = await db();
      if (!opened.ok) return NO_STORAGE;
      let check = storageChecks.get(factory);
      if (check === undefined) {
        check = probeStorage(opened.value, subtle).catch(() => NO_STORAGE);
        storageChecks.set(factory, check);
      }
      const form = await check;
      if (!form.ok) return form;
      if (form.value === "direct") return makeClientKey(subtle);

      const made = await makeWrappedKey(subtle);
      if (!made.ok) return NO_STORAGE;
      const privateKey = await unwrap(subtle, made.value.privateKey);
      return privateKey === undefined
        ? NO_STORAGE
        : { ok: true, value: { ...made.value, privateKey } };
    },
    read: async () => {
      const opened = await db();
      if (!opened.ok) return opened;
      const read = await run<unknown>(opened.value, "readonly", (store, done, onSuccess) => {
        onSuccess(store.get(KEY), done);
      });
      if (!read.ok) return "unreadable" in read ? NO_RECORD : read;
      if (!isDiskRecord(read.value)) return NO_RECORD;
      const key = read.value.key.privateKey;
      const privateKey = isDirect(key)
        ? key
        : subtle === undefined
          ? undefined
          : await unwrap(subtle, key);
      return privateKey === undefined
        ? NO_RECORD
        : { ok: true, value: withPrivate(read.value, privateKey) };
    },
    write: async (record) => {
      const opened = await db();
      if (!opened.ok) return opened;
      const written = await run<StoredClient>(
        opened.value,
        "readwrite",
        (store, done, onSuccess) => {
          onSuccess(store.put(onDisk(record), KEY), () => {
            done(record);
          });
        },
      );
      return written.ok ? written : FAILED;
    },
    update: async (change) => {
      const opened = await db();
      if (!opened.ok) return opened;
      const updated = await run<StoredClient | undefined>(
        opened.value,
        "readwrite",
        (store, done, onSuccess) => {
          onSuccess(store.get(KEY), (value: unknown) => {
            if (!isDiskRecord(value)) {
              done(undefined);
              return;
            }
            /** Applies the change only after the stored private key is usable. */
            const write = (privateKey: CryptoKey | undefined) => {
              if (privateKey === undefined) {
                done(undefined);
                return;
              }
              const next = change(withPrivate(value, privateKey));
              onSuccess(store.put(onDisk(next), KEY), () => {
                done(next);
              });
            };
            const key = value.key.privateKey;
            if (isDirect(key)) write(key);
            else if (subtle === undefined) done(undefined);
            else afterUnwrap(store, onSuccess, unwrap(subtle, key), write);
          });
        },
      );
      return !updated.ok && "unreadable" in updated ? NO_RECORD : updated;
    },
    clear: async () => {
      const opened = await db();
      if (!opened.ok) return opened;
      const cleared = await run<undefined>(opened.value, "readwrite", (store, done, onSuccess) => {
        onSuccess(store.delete(KEY), () => {
          done(undefined);
        });
      });
      return cleared.ok ? cleared : FAILED;
    },
  };
}
