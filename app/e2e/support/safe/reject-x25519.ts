/** Reproduces WebKit's result getter failure inside a Chromium page. */
export function rejectStoredX25519(): void {
  const descriptor: { get?: (this: IDBRequest<unknown>) => unknown } | undefined =
    Object.getOwnPropertyDescriptor(IDBRequest.prototype, "result");
  const result = descriptor?.get;
  if (result === undefined) throw new Error("IndexedDB has no request result getter");
  Object.defineProperty(IDBRequest.prototype, "result", {
    ...descriptor,
    get(this: IDBRequest<unknown>): unknown {
      const value: unknown = result.call(this);
      const source = this.source;
      if (!(source instanceof IDBObjectStore) || source.transaction.db.name !== "hsn-app")
        return value;
      const key =
        (value as { key?: { privateKey?: unknown } } | undefined)?.key?.privateKey ?? value;
      if (key instanceof CryptoKey && key.algorithm.name === "X25519") {
        sessionStorage.setItem("rejected-x25519", "1");
        throw new DOMException("The object can not be cloned.", "DataCloneError");
      }
      return value;
    },
  });
}
