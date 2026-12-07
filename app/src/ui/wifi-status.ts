import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { phoneRequest } from "../pairing/hub";
import { useHub, useLive } from "./hub-context";

/** Reads Wi-Fi status on entry and return, polling only while the device list is open. */
export function useWifiStatus(enabled = true, poll = false) {
  const { v2 } = useHub();
  const focused = useIsFocused();
  const connected = useLive((s) => s.connection.kind === "open");
  const session = useLive((s) => s.session);
  const people = useLive((s) => s.stale.people);
  const queries = useQueryClient();
  const queryKey = ["site.wifiStatus", session?.hub, session?.client, session?.boot, people];
  const active = enabled && focused && connected && session !== null && v2 !== undefined;
  const read = useQuery({
    queryKey,
    /** Requests status through the current hub session. */
    queryFn: () =>
      v2 === undefined
        ? Promise.resolve({ ok: false, local: "offline" } as const)
        : phoneRequest(v2, "site.wifiStatus", {}),
    enabled: active,
    staleTime: 0,
    /** Polls while the disclosure and its device rows are visible. */
    refetchInterval: (query) => {
      const outcome = query.state.data;
      return active &&
        poll &&
        outcome?.ok === true &&
        outcome.value.version > 0 &&
        outcome.value.devices.length > 0
        ? 15_000
        : false;
    },
  });

  /** Starts a fresh read even if a request made before the save is still in flight. */
  async function refresh() {
    if (v2 === undefined) return;
    await queries.cancelQueries({ queryKey, exact: true });
    await read.refetch();
  }

  return { data: connected && read.data?.ok === true ? read.data.value : undefined, refresh };
}
