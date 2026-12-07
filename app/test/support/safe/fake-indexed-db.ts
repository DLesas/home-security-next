/** A small client-store fake with asynchronous callbacks and atomic read-write transactions. */
export function fakeIndexedDb() {
  const values = new Map<string, unknown>();
  const fake = {
    factory: { open } as unknown as IDBFactory,
    values,
    mode: "normal" as "normal" | "safari" | "unreadable" | "error",
    probeWrites: 0,
    cloneErrors: 0,
  };
  let transactions = Promise.resolve();

  /** Opens the same database each time, including for a fresh record store. */
  function open() {
    const request = { result: { transaction }, onsuccess: undefined as (() => void) | undefined };
    setImmediate(() => {
      request.onsuccess?.();
    });
    return request;
  }

  /** Recognizes raw probes and the private half of the persisted client record. */
  function isX25519(value: unknown): boolean {
    const key = (value as { key?: { privateKey?: unknown } } | undefined)?.key?.privateKey ?? value;
    return key instanceof CryptoKey && key.algorithm.name === "X25519";
  }

  /** Serializes transactions and permits requests from the body or an active callback. */
  function transaction() {
    let active = true;
    let aborted = false;
    const pending: (() => void)[] = [];
    let working: Map<string, unknown>;
    const tx = {
      oncomplete: undefined as (() => void) | undefined,
      onabort: undefined as (() => void) | undefined,
      abort: () => {
        aborted = true;
      },
      objectStore: () => ({
        get: (key: string) => enqueue(() => working.get(key), true),
        getKey: (key: string) => enqueue(() => (working.has(key) ? key : undefined)),
        put: (value: unknown, key: string) =>
          enqueue(() => {
            if (key !== "hub") fake.probeWrites += 1;
            working.set(key, value);
            return key;
          }),
        delete: (key: string) => enqueue(() => void working.delete(key)),
      }),
    };

    /** A completed get can still throw when the caller accesses its result. */
    function enqueue(work: () => unknown, readsValue = false) {
      if (!active) throw new DOMException("Inactive transaction", "TransactionInactiveError");
      let value: unknown;
      const request = {
        onsuccess: undefined as (() => void) | undefined,
        get result() {
          if (readsValue && fake.mode === "error") throw new Error("Read failed");
          if (
            readsValue &&
            (fake.mode === "unreadable" || (fake.mode === "safari" && isX25519(value)))
          ) {
            fake.cloneErrors += 1;
            throw new DOMException("The object can not be cloned.", "DataCloneError");
          }
          return value;
        },
      };
      pending.push(() => {
        value = work();
        request.onsuccess?.();
      });
      return request;
    }

    active = false;
    transactions = transactions.then(
      () =>
        new Promise<void>((resolve) => {
          working = new Map(values);
          /** Runs one request per turn, as IndexedDB does, then commits or aborts. */
          const next = () => {
            const work = pending.shift();
            if (aborted) {
              tx.onabort?.();
            } else if (work !== undefined) {
              active = true;
              work();
              active = false;
              setImmediate(next);
              return;
            } else {
              values.clear();
              for (const [key, value] of working) values.set(key, value);
              tx.oncomplete?.();
            }
            resolve();
          };
          setImmediate(next);
        }),
    );
    active = true;
    queueMicrotask(() => {
      active = false;
    });
    return tx;
  }

  return fake;
}
