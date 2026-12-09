/** Disable Zod's eval probe before the web client loads the protocol schemas under CSP. */
if (typeof window !== "undefined") {
  // Zod preserves this shared config when it loads, including across CJS and ESM builds.
  const scope = globalThis as typeof globalThis & { __zod_globalConfig?: { jitless?: boolean } };
  (scope.__zod_globalConfig ??= {}).jitless = true;
}
