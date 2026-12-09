/**
 * Opening serial ports on sight (hub-design.md section 3, "Serial links"; protocol.md §10): a
 * port with Espressif's USB vendor number, and every path given with `--serial <path>` (the
 * bench's pseudo-terminals). With discovery disabled, only those paths are tried. Linux watches
 * `/dev` and macOS reads its names every two seconds because Bun's folder watch misses changes
 * there. A changed set of watched names triggers a rescan. Other `--serial` folders use folder
 * watches, and Windows discovery uses registry notifications.
 */
import type { FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { err, ok, okAsync, type Result, type ResultAsync } from "neverthrow";
import type { HubError } from "../../core/model/errors.ts";
import { readFolderNames, stopWatching, watchFolder } from "../safe/fs.ts";
import { listSerialPorts } from "../safe/serial.ts";
import { watchWindowsSerial, WINDOWS_SERIAL } from "../safe/serial-windows.ts";
import type { LinkError } from "../../ports/links.ts";

/** Espressif's USB vendor number (protocol.md §10), as `serialport` lists it. */
export const ESPRESSIF_VENDOR_ID = "303a";

/** Where new serial devices appear (Linux and macOS). */
export const DEVICE_FOLDER = "/dev";

const DEVICE_POLL_MS = 2_000;

/** How many polls in a row try again to open a port that closed while its name stayed. */
const REOPEN_TRIES = 5;

/** Runs a folder check at each interval and returns the function that cancels it. */
function repeatDeviceCheck(check: () => void, intervalMs: number): () => void {
  const timer = setInterval(check, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

/** What the watcher opens and how it reports failures. */
export interface UsbWatchOptions {
  /** The paths given with `--serial`, opened whether or not they are Espressif's. */
  readonly extraPaths: readonly string[];
  /** Lists and follows Espressif ports unless disabled. */
  readonly discover?: boolean;
  /** The folders to watch; each extra path's folder and, with discovery, `/dev` by default. */
  readonly folders?: readonly string[];
  /** Lists the system's ports; `listSerialPorts` by default (tests give their own). */
  readonly list?: typeof listSerialPorts;
  /** Selects macOS folder polling; defaults to the host platform. */
  readonly platform?: NodeJS.Platform;
  /** Reads directory entry names for macOS polling. */
  readonly readDeviceNames?: typeof readFolderNames;
  /** Schedules macOS folder reads and returns a function that cancels them. */
  readonly repeatDeviceCheck?: typeof repeatDeviceCheck;
  /** Reports a failed port listing, folder watch or read, or port open. */
  readonly failed: (error: HubError) => void;
  /** The Windows watcher has armed its first registry notice. */
  readonly started?: () => void;
}

/** What the watcher needs of the serial links (`SerialLinks`). */
export interface PortOpener {
  has(path: string): boolean;
  open(path: string): Result<unknown, LinkError>;
}

/** Opens serial ports as they appear (section 3). */
export class UsbWatch {
  readonly #serial: PortOpener;
  readonly #options: UsbWatchOptions;
  readonly #watchers: FSWatcher[] = [];
  #cancelDeviceCheck: (() => void) | undefined;
  #scanning: Promise<void> | undefined;
  #again = false;
  #windows: { close(): Promise<void> } | undefined;
  #closed: Promise<void> | undefined;
  #stopped = false;
  /** The paths this watcher opened, and the polls left to reopen each one that has closed. */
  readonly #opened = new Map<string, number>();

  constructor(serial: PortOpener, options: UsbWatchOptions) {
    this.#serial = serial;
    this.#options = options;
  }

  /** Starts watching and opens what is there now. */
  start(): Result<void, HubError>[] {
    const discover = this.#options.discover !== false;
    if (discover && WINDOWS_SERIAL && this.#options.folders === undefined) {
      let armed = false;
      return [
        watchWindowsSerial(
          () => {
            armed = true;
            this.#options.started?.();
            this.scan();
          },
          () => {
            this.scan();
          },
          (error) => {
            if (this.#stopped) return;
            this.#options.failed(error);
            if (!armed) this.scan();
          },
        ).match(
          (watcher) => {
            this.#windows = watcher;
            return ok(undefined);
          },
          (error) => {
            this.scan();
            return err(error);
          },
        ),
      ];
    }
    const folders = this.#options.folders ?? [
      ...(discover ? [DEVICE_FOLDER] : []),
      ...this.#options.extraPaths.map((p) => dirname(p)),
    ];
    const platform = this.#options.platform ?? process.platform;
    const watched = [...new Set(folders)].map((folder) => {
      if (platform === "darwin" && folder === DEVICE_FOLDER) {
        this.#cancelDeviceCheck ??= this.#pollDeviceFolder();
        return ok(undefined);
      }
      return watchFolder(
        folder,
        () => {
          this.scan();
        },
        this.#options.failed,
      ).map((watcher) => {
        this.#watchers.push(watcher);
      });
    });
    // What is there now, watched or not: `--serial` paths open with `--no-usb-watch` too.
    this.scan();
    return watched;
  }

  stop(): void {
    if (WINDOWS_SERIAL) {
      this.#stopped = true;
      this.#closed = this.#windows?.close();
    }
    this.#cancelDeviceCheck?.();
    this.#cancelDeviceCheck = undefined;
    for (const watcher of this.#watchers.splice(0)) {
      stopWatching(watcher).match(
        () => undefined,
        (error) => {
          this.#options.failed(error);
        },
      );
    }
  }

  /** Lists the ports once and opens the new ones; a scan asked for during one runs after it. */
  scan(): void {
    if (this.#stopped) return;
    if (this.#scanning !== undefined) {
      this.#again = true;
      return;
    }
    this.#scanning = this.#scanOnce()
      .match(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        this.#scanning = undefined;
        if (this.#again) {
          this.#again = false;
          this.scan();
        }
      });
  }

  /** Waits for the scans in progress, if any (for tests and a clean stop). */
  async settled(): Promise<void> {
    if (this.#closed !== undefined) await this.#closed;
    while (this.#scanning !== undefined) await this.#scanning;
  }

  /** Takes a baseline before the startup scan and scans again when the watched names change. */
  #pollDeviceFolder(): () => void {
    const readNames = this.#options.readDeviceNames ?? readFolderNames;
    const explicitNames = new Set(
      this.#options.extraPaths
        .filter((path) => dirname(path) === DEVICE_FOLDER)
        .map((path) => basename(path)),
    );
    /** Takes a snapshot of watched names and reports a read failure without changing the baseline. */
    const read = () =>
      readNames(DEVICE_FOLDER).match(
        (names) =>
          new Set(
            names.filter((name) =>
              this.#options.discover === false ? explicitNames.has(name) : name.startsWith("cu."),
            ),
          ),
        (error) => {
          this.#options.failed(error);
          return undefined;
        },
      );
    let previous = read();
    return (this.#options.repeatDeviceCheck ?? repeatDeviceCheck)(() => {
      const next = read();
      if (next === undefined) return;
      const before = previous;
      previous = next;
      if (before?.size !== next.size || [...next].some((name) => !before.has(name))) this.scan();
      else if (this.#closedWithNameLeft(next)) this.scan();
    }, DEVICE_POLL_MS);
  }

  /**
   * A board that resets drops its port and brings it back under the same name, often between two
   * polls, so the names never change. True when a port this watcher opened is closed while its
   * name is there, for a few polls in a row; then it waits for the names to change.
   */
  #closedWithNameLeft(names: ReadonlySet<string>): boolean {
    let found = false;
    for (const [path, left] of this.#opened) {
      if (this.#serial.has(path)) {
        this.#opened.set(path, REOPEN_TRIES);
        continue;
      }
      if (dirname(path) !== DEVICE_FOLDER || !names.has(basename(path))) {
        this.#opened.delete(path);
        continue;
      }
      if (left <= 0) continue;
      this.#opened.set(path, left - 1);
      found = true;
    }
    return found;
  }

  /** Opens newly found Espressif ports and explicit paths, or only explicit paths. */
  #scanOnce(): ResultAsync<void, never> {
    const list = this.#options.list ?? listSerialPorts;
    const listed = this.#options.discover === false ? okAsync([]) : list();
    return listed
      .orElse((error) => {
        this.#options.failed(error);
        return okAsync([]);
      })
      .andThen((ports) => {
        if (this.#stopped) return okAsync(undefined);
        const wanted = new Set([
          ...ports.filter((p) => p.vendorId === ESPRESSIF_VENDOR_ID).map((p) => p.path),
          ...this.#options.extraPaths,
        ]);
        for (const path of wanted) {
          if (this.#serial.has(path)) continue;
          this.#serial.open(path).match(
            () => {
              this.#opened.set(path, REOPEN_TRIES);
            },
            (error) => {
              // A `--serial` path that does not exist yet is opened when it appears.
              this.#options.failed(error);
            },
          );
        }
        return okAsync(undefined);
      });
  }
}
