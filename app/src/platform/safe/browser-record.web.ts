/** IndexedDB's throwing operations and event callbacks, behind the record store's results. */
import type { Stored } from "../client-key";

const FAILED = { ok: false, fault: "failed" } as const;
const UNAVAILABLE = { ok: false, fault: "unavailable" } as const;

/** Treats a refused Web Crypto operation as an absent result. */
export async function tryCrypto<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    return undefined;
  }
}

/** Opens the record database and creates its one store on first use. */
export function openRecordDb(
  factory: IDBFactory,
  database: string,
  version: number,
  store: string,
): Promise<Stored<IDBDatabase>> {
  return new Promise((resolve) => {
    try {
      const request = factory.open(database, version);
      request.onupgradeneeded = () => {
        try {
          request.result.createObjectStore(store);
        } catch {
          resolve(FAILED);
          abort(request.transaction);
        }
      };
      request.onsuccess = () => {
        try {
          resolve({ ok: true, value: request.result });
        } catch {
          resolve(FAILED);
        }
      };
      /** Opening normally fails when the browser blocks access to its database. */
      const unavailable = () => {
        resolve(UNAVAILABLE);
      };
      request.onerror = unavailable;
      request.onblocked = unavailable;
    } catch {
      resolve(UNAVAILABLE);
    }
  });
}

/** Rolls back queued writes when an operation inside a transaction fails. */
function abort(transaction: IDBTransaction | null): void {
  try {
    transaction?.abort();
  } catch {
    // The transaction may already have ended.
  }
}

export type OnSuccess = <T>(request: IDBRequest<T>, consume: (value: T) => void) => void;
type TransactionResult<T> = Stored<T> | (typeof FAILED & { readonly unreadable: true });

/** Runs one transaction and guards every request callback, including the result getter. */
export function runRecordTransaction<T>(
  database: IDBDatabase,
  name: string,
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore, done: (value: T) => void, onSuccess: OnSuccess) => void,
): Promise<TransactionResult<T>> {
  return new Promise((resolve) => {
    let transaction: IDBTransaction | null = null;
    try {
      const active = database.transaction(name, mode);
      transaction = active;
      let result: { value: T } | undefined;
      active.oncomplete = () => {
        resolve(result === undefined ? FAILED : { ok: true, ...result });
      };
      /** Settles a transaction that cannot commit. */
      const fail = () => {
        resolve(FAILED);
      };
      active.onerror = fail;
      active.onabort = fail;
      body(
        active.objectStore(name),
        (value) => {
          result = { value };
        },
        (request, consume) => {
          request.onsuccess = () => {
            // WebKit can fail here even though the get request itself succeeded.
            let reading = true;
            try {
              const value = request.result;
              reading = false;
              consume(value);
            } catch (error) {
              resolve(
                reading && error instanceof DOMException && error.name === "DataCloneError"
                  ? { ...FAILED, unreadable: true }
                  : FAILED,
              );
              abort(active);
            }
          };
        },
      );
    } catch {
      resolve(FAILED);
      abort(transaction);
    }
  });
}
