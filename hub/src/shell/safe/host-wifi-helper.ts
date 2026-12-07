/** One bounded exchange over the Windows installer's private local socket. */
import { rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { win32 } from "node:path";
import { err, ok, Result, ResultAsync } from "neverthrow";
import { z } from "zod";
import { LineReader } from "../control/lines.ts";
import { windowsSystemTool } from "./host-wifi-windows.ts";

const SERVICE = "HSNHubWifi";
const LINE_LIMIT = 1024;
export const WIFI_HELPER_TIMEOUT_MS = 14_500;
export const WIFI_HELPER_ARG = "--host-wifi-helper";
export type WifiHelperMode = "probe" | "read";

const replySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("wifi"), name: z.string().min(1), password: z.string() }),
  z.strictObject({ kind: z.enum(["ready", "notWifi", "noSavedPassword", "readFailed"]) }),
]);
export type WifiHelperReply = z.infer<typeof replySchema>;

/** The installer protects this directory and grants the hub write access to the socket alone. */
export function wifiHelperSocket(): string | undefined {
  const programFiles = process.env.ProgramFiles;
  return process.platform === "win32" && programFiles
    ? win32.join(programFiles, "HSN Hub", "bin", "wifi-helper", "answer.sock")
    : undefined;
}

/** Starts the installed demand service with no arguments from the request. */
async function startService(timeout: number): Promise<"started" | "busy" | "missing"> {
  const exe = windowsSystemTool("sc.exe");
  if (exe.isErr()) return "missing";
  const result = await ResultAsync.fromThrowable(
    () =>
      Bun.spawn([exe.value, "start", SERVICE], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        timeout,
        windowsHide: true,
      }).exited,
    () => "missing" as const,
  )();
  const code = result.unwrapOr(-1);
  if (code === 0) return "started";
  return code === 1056 || code === 1061 ? "busy" : "missing";
}

/** Reads and validates one response, without carrying parse errors across the socket boundary. */
export function exchangeWifi(path: string, mode: WifiHelperMode, timeout: number) {
  return new Promise<Result<WifiHelperReply, "connect" | "answer">>((resolve) => {
    const socket = connect(path);
    const lines = new LineReader(LINE_LIMIT);
    let connected = false;
    /** Closes the socket and releases the exchange's timer. */
    const finish = (result: Result<WifiHelperReply, "connect" | "answer">): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish(err(connected ? "answer" : "connect"));
    }, timeout);
    socket.once("connect", () => {
      connected = true;
      socket.write(`${mode}\n`);
    });
    socket.on("error", () => {
      finish(err(connected ? "answer" : "connect"));
    });
    socket.once("end", () => {
      finish(err("answer"));
    });
    socket.on("data", (bytes: Buffer) => {
      const [line] = lines.push(bytes);
      if (line === undefined) return;
      if (line.kind === "tooLong") {
        finish(err("answer"));
        return;
      }
      const parsed = Result.fromThrowable(() => replySchema.safeParse(JSON.parse(line.text)))();
      const reply = parsed.unwrapOr(undefined);
      finish(reply?.success ? ok(reply.data) : err("answer"));
    });
  });
}

/** Starts the service and waits for its one response within the caller's absolute deadline. */
export async function callWifiHelper(
  mode: WifiHelperMode,
  deadline = performance.now() + WIFI_HELPER_TIMEOUT_MS,
) {
  const path = wifiHelperSocket();
  if (path === undefined) return undefined;
  let startAgain = true;
  let retryStartAt = 0;
  while (performance.now() < deadline) {
    if (startAgain && performance.now() >= retryStartAt) {
      const started = await startService(Math.max(1, Math.min(2000, deadline - performance.now())));
      if (started === "missing") return undefined;
      startAgain = started === "busy";
      retryStartAt = performance.now() + 300;
    }
    const left = deadline - performance.now();
    if (left <= 0) return undefined;
    const answer = await exchangeWifi(path, mode, left);
    if (answer.isOk()) return answer.value;
    if (answer.error === "answer") return undefined;
    await Bun.sleep(Math.min(30, Math.max(0, deadline - performance.now())));
  }
  return undefined;
}

/** Serves one fixed request on a path inside the installer-controlled directory, then exits. */
export function serveWifiOnce(
  path: string,
  answer: (mode: WifiHelperMode) => PromiseLike<WifiHelperReply>,
  timeout = WIFI_HELPER_TIMEOUT_MS,
): Promise<number> {
  return new Promise((resolve) => {
    let connection: Socket | undefined;
    let finished = false;
    const server = createServer();
    /** Stops accepting, closes the active connection and returns only an exit status. */
    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      connection?.destroy();
      server.close();
      resolve(code);
    };
    const timer = setTimeout(() => {
      finish(1);
    }, timeout);
    server.once("error", () => {
      finish(1);
    });
    server.on("connection", (socket) => {
      if (connection !== undefined) {
        socket.destroy();
        return;
      }
      connection = socket;
      const lines = new LineReader(5);
      socket.once("error", () => {
        finish(1);
      });
      socket.once("close", () => {
        finish(1);
      });
      socket.on("data", (bytes: Buffer) => {
        const [line, extra] = lines.push(bytes);
        if (line === undefined) return;
        if (
          extra !== undefined ||
          line.kind !== "line" ||
          (line.text !== "probe" && line.text !== "read")
        ) {
          finish(1);
          return;
        }
        socket.pause();
        void answer(line.text).then(
          (reply) =>
            socket.end(`${JSON.stringify(reply)}\n`, () => {
              finish(0);
            }),
          () => {
            finish(1);
          },
        );
      });
    });
    const bound = Result.fromThrowable(() => {
      rmSync(path, { force: true });
      server.listen(path);
    })();
    if (bound.isErr()) finish(1);
  });
}
