/** Keeps the last successful observation and passes changes only to the hub. */
import type { HostNetwork } from "../../core/model/events.ts";
import { type ReadHostNetwork, sameHostNetwork } from "./index.ts";

const WARN_INTERVAL_MS = 60 * 60_000;

/** Makes one asynchronous poll at a time, with a monotonic clock for warning throttling. */
export function hostNetworkPoll(
  read: ReadHostNetwork,
  changed: (network: HostNetwork) => void,
  warn: (why: string) => void,
  now: () => number,
  stopped: () => boolean,
): () => Promise<void> {
  let last: HostNetwork | undefined;
  let warnedAt = -Infinity;
  let pending = false;

  return async () => {
    if (pending || stopped()) return;
    pending = true;
    const network = await read();
    pending = false;
    if (stopped()) return;
    if (network.kind === "unknown") {
      const at = now();
      if (at - warnedAt >= WARN_INTERVAL_MS) {
        warnedAt = at;
        warn(network.why);
      }
      return;
    }
    if (!sameHostNetwork(last, network)) {
      last = network;
      changed(network);
    }
  };
}
