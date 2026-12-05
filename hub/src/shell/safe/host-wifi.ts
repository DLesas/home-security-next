/** Capture host network tool output without a shell and keep child text out of errors. */
import { err, Result, ResultAsync } from "neverthrow";
import { windowsCommandText } from "./host-wifi-windows.ts";

/** An injected runner returns stdout only after a successful exit. */
export type HostTool = (
  argv: string[],
  timeout?: number,
) => PromiseLike<Result<string, "toolFailed">>;

/** Runs a host tool asynchronously with no inherited terminal or shell interpretation. */
export function runHostTool(
  argv: string[],
  timeout?: number,
  asUser?: { readonly uid: number; readonly gid: number },
): ReturnType<HostTool> {
  return ResultAsync.fromThrowable(
    async () => {
      const child = Bun.spawn(argv, {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
        ...asUser,
        ...(process.platform === "win32"
          ? {}
          : {
              env: {
                ...(process.geteuid?.() === 0 ? {} : process.env),
                LC_ALL: process.platform === "linux" ? "C.UTF-8" : "C",
              },
            }),
        ...(timeout === undefined ? {} : { timeout, killSignal: "SIGKILL" }),
      });
      const [code, bytes] = await Promise.all([child.exited, new Response(child.stdout).bytes()]);
      return { code, bytes };
    },
    () => "toolFailed" as const,
  )().andThen(({ code, bytes }) =>
    code !== 0
      ? err("toolFailed" as const)
      : process.platform === "win32"
        ? windowsCommandText(bytes)
        : Result.fromThrowable(
            () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
            () => "toolFailed" as const,
          )(),
  );
}
