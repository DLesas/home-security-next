/**
 * The send queue's limit (hub-design.md section 3: a link whose queue passes 64 frames drops the
 * newest and reports it), opening serial ports on sight (section 3), and the
 * bench's lockstep link (section 11).
 */
import { describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from "neverthrow";
import type { HubError } from "../../../src/core/model/errors.ts";
import type { HubEvent } from "../../../src/core/model/events.ts";
import { type LinkId, linkId, type SendRef, sendRef } from "../../../src/core/model/ids.ts";
import type { LinkError } from "../../../src/ports/links.ts";
import { LockstepLinks } from "../../../src/shell/links/lockstep.ts";
import { SEND_QUEUE_LIMIT, SendQueue } from "../../../src/shell/links/queue.ts";
import { LinkRegistry } from "../../../src/shell/links/registry.ts";
import {
  DEVICE_FOLDER,
  type PortOpener,
  UsbWatch,
  type UsbWatchOptions,
} from "../../../src/shell/links/usb-watch.ts";
import { linkError } from "../../../src/shell/safe/link-error.ts";

async function until(condition: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!condition() && Date.now() - start < ms) await Bun.sleep(5);
  expect(condition()).toBe(true);
}

describe("the send queue", () => {
  test("holds 64 frames; the 65th, the newest, is refused as queueFull; they leave in order", async () => {
    const written: number[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = new SendQueue(
      (bytes) => ResultAsync.fromSafePromise(gate.then(() => void written.push(bytes[0] ?? -1))),
      () => undefined,
    );
    expect(SEND_QUEUE_LIMIT).toBe(64);
    for (let i = 0; i < 64; i++)
      expect(queue.push(Uint8Array.from([i]), sendRef(1)).isOk()).toBe(true);
    const full = queue.push(Uint8Array.from([64]), sendRef(1));
    expect(full.isErr() && full.error.code).toBe("queueFull");
    release();
    await until(() => written.length === 64);
    expect(written).toEqual(Array.from({ length: 64 }, (_, i) => i));
    expect(queue.push(Uint8Array.from([65]), sendRef(1)).isOk()).toBe(true);
  });

  test("a failed write stops the queue and is reported once, naming every send that will not leave", async () => {
    const failures: { error: LinkError; refs: readonly SendRef[] }[] = [];
    const queue = new SendQueue(
      () => errAsync(linkError("writeFailed", "test", "broken")),
      (error, refs) => failures.push({ error, refs }),
    );
    expect(queue.push(Uint8Array.from([1]), sendRef(1)).isOk()).toBe(true);
    expect(queue.push(Uint8Array.from([2]), sendRef(2)).isOk()).toBe(true);
    await until(() => failures.length === 1);
    await Bun.sleep(10);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.refs).toEqual([sendRef(1), sendRef(2)]);
    const after = queue.push(Uint8Array.from([3]), sendRef(1));
    expect(after.isErr() && after.error.code).toBe("closed");
  });
});

describe("opening serial ports on sight", () => {
  function opener(): PortOpener & { readonly opened: string[] } {
    const opened: string[] = [];
    return {
      opened,
      has: (path) => opened.includes(path),
      open: (path): Result<unknown, LinkError> => {
        if (path.includes("missing")) return err(linkError("writeFailed", "test", "no such port"));
        opened.push(path);
        return ok(undefined);
      },
    };
  }

  test("at start: Espressif's ports and the --serial paths, nothing else; a missing path is reported", async () => {
    const ports = opener();
    const failed: string[] = [];
    let lists = 0;
    const folder = mkdtempSync(join(tmpdir(), "hsn-watch-"));
    const watch = new UsbWatch(ports, {
      extraPaths: ["/dev/pts/7", "/dev/missing"],
      folders: [folder],
      list: () => {
        lists++;
        return okAsync([
          { path: "/dev/ttyACM0", vendorId: "303a" },
          { path: "/dev/ttyUSB0", vendorId: "10c4" },
          { path: "/dev/ttyS0", vendorId: undefined },
        ]);
      },
      failed: (e) => failed.push(e.message),
    });
    expect(watch.start().every((r) => r.isOk())).toBe(true);
    await watch.settled();
    expect(ports.opened.toSorted()).toEqual(["/dev/pts/7", "/dev/ttyACM0"]);
    expect(failed).toEqual(["no such port"]);
    expect(lists).toBe(1);
    watch.stop();
    rmSync(folder, { recursive: true });
  });

  test("without discovery, opens only explicit ports at startup and as they appear", async () => {
    const folder = mkdtempSync(join(tmpdir(), "hsn-watch-"));
    const present = join(folder, "present");
    const later = join(folder, "later");
    const ports = opener();
    const open: PortOpener["open"] = (path) =>
      existsSync(path) ? ports.open(path) : err(linkError("writeFailed", "test", "not there"));
    const list = mock<NonNullable<UsbWatchOptions["list"]>>(() =>
      okAsync([{ path: join(folder, "unlisted"), vendorId: "303a" }]),
    );
    const watch = new UsbWatch(
      { has: (path) => ports.has(path), open },
      {
        extraPaths: [present, later],
        discover: false,
        list,
        failed: () => undefined,
      },
    );
    writeFileSync(present, "");
    expect(watch.start().every((r) => r.isOk())).toBe(true);
    await watch.settled();
    const atStartup = [...ports.opened];
    writeFileSync(later, "");
    await until(() => ports.opened.includes(later));
    await watch.settled();
    watch.stop();
    rmSync(folder, { recursive: true });
    expect(list).not.toHaveBeenCalled();
    expect(atStartup).toEqual([present]);
    expect(ports.opened).toEqual([present, later]);
  });

  test("lists again only when the watched folder changes, never on a timer", async () => {
    const ports = opener();
    let present = false;
    let lists = 0;
    const folder = mkdtempSync(join(tmpdir(), "hsn-watch-"));
    const watch = new UsbWatch(ports, {
      extraPaths: [],
      folders: [folder],
      list: () => {
        lists++;
        return okAsync(present ? [{ path: "/dev/ttyACM1", vendorId: "303A".toLowerCase() }] : []);
      },
      failed: () => undefined,
    });
    expect(watch.start().every((r) => r.isOk())).toBe(true);
    await watch.settled();
    await Bun.sleep(300);
    expect(lists).toBe(1);
    present = true;
    writeFileSync(join(folder, "ttyACM1"), "");
    await until(() => ports.opened.includes("/dev/ttyACM1"));
    await watch.settled();
    watch.stop();
    rmSync(folder, { recursive: true });
  });

  test("a folder that cannot be watched is an error from start", () => {
    const watch = new UsbWatch(opener(), {
      extraPaths: [],
      folders: ["/no/such/folder/hsn"],
      list: () => okAsync([]),
      failed: () => undefined,
    });
    expect(watch.start().map((r) => r.isErr())).toEqual([true]);
  });

  /** Starts macOS discovery with a manually advanced timer and fake directory and port listings. */
  async function darwinWatch(
    initial: readonly string[] = [],
    options: Partial<Pick<UsbWatchOptions, "discover" | "extraPaths">> = {},
  ) {
    let check: (() => void) | undefined;
    const readDeviceNames = mock<NonNullable<UsbWatchOptions["readDeviceNames"]>>(() =>
      ok(initial),
    );
    const repeat = mock<NonNullable<UsbWatchOptions["repeatDeviceCheck"]>>((callback) => {
      check = callback;
      return () => {
        check = undefined;
      };
    });
    const ports = opener();
    const list = mock<NonNullable<UsbWatchOptions["list"]>>(() => okAsync([]));
    const failed = mock<UsbWatchOptions["failed"]>(() => undefined);
    const watch = new UsbWatch(ports, {
      extraPaths: [],
      folders: [DEVICE_FOLDER],
      platform: "darwin",
      readDeviceNames,
      repeatDeviceCheck: repeat,
      list,
      failed,
      ...options,
    });
    expect(watch.start().map((result) => result.isOk())).toEqual([true]);
    await watch.settled();
    return {
      watch,
      ports,
      list,
      failed,
      repeat,
      readDeviceNames,
      /** Advances one interval and waits for any resulting scan. */
      tick: async () => {
        check?.();
        await watch.settled();
      },
    };
  }

  test("a new macOS call-out name triggers exactly one scan and opens the listed port", async () => {
    const { list, ports, repeat, readDeviceNames, tick } = await darwinWatch(["cu.existing"]);
    expect(repeat).toHaveBeenCalledTimes(1);
    expect(repeat).toHaveBeenCalledWith(expect.any(Function), 2_000);
    expect(readDeviceNames.mock.calls).toEqual([[DEVICE_FOLDER]]);
    expect(list).toHaveBeenCalledTimes(1);
    list.mockReturnValue(okAsync([{ path: "/dev/cu.new", vendorId: "303a" }]));
    readDeviceNames.mockReturnValue(ok(["cu.existing", "cu.new"]));
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
    expect(ports.opened).toEqual(["/dev/cu.new"]);
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
  });

  test("macOS opens a port again when it closed and its name never left (a board that reset)", async () => {
    const { list, ports, readDeviceNames, tick } = await darwinWatch(["cu.existing"]);
    list.mockReturnValue(okAsync([{ path: "/dev/cu.board", vendorId: "303a" }]));
    readDeviceNames.mockReturnValue(ok(["cu.existing", "cu.board"]));
    await tick();
    expect(ports.opened).toEqual(["/dev/cu.board"]);
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
    // The link closes; the folder's names are the same at the next poll.
    ports.opened.length = 0;
    await tick();
    expect(list).toHaveBeenCalledTimes(3);
    expect(ports.opened).toEqual(["/dev/cu.board"]);
    await tick();
    expect(list).toHaveBeenCalledTimes(3);
  });

  test("macOS stops trying a closed port after five polls, until the names change", async () => {
    const { list, ports, readDeviceNames, tick } = await darwinWatch(["cu.existing"]);
    list.mockReturnValue(okAsync([{ path: "/dev/cu.board", vendorId: "303a" }]));
    readDeviceNames.mockReturnValue(ok(["cu.existing", "cu.board"]));
    await tick();
    ports.opened.length = 0;
    list.mockReturnValue(okAsync([]));
    for (let i = 0; i < 8; i++) await tick();
    expect(list).toHaveBeenCalledTimes(2 + 5);
  });

  test("macOS scans only when the call-out set changes, even at the same size", async () => {
    const { list, readDeviceNames, tick } = await darwinWatch(["cu.first", "cu.second"]);
    readDeviceNames.mockReturnValue(ok(["cu.second", "tty.usb", "cu.first"]));
    await tick();
    expect(list).toHaveBeenCalledTimes(1);
    readDeviceNames.mockReturnValue(ok(["cu.second", "cu.replacement"]));
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
  });

  test("macOS watches explicit /dev names with discovery off", async () => {
    const { watch, ports, list, readDeviceNames, tick } = await darwinWatch([], {
      discover: false,
      extraPaths: ["/dev/tty.later"],
    });
    // Simulate the explicit port closing after startup.
    ports.opened.length = 0;
    readDeviceNames.mockReturnValue(ok(["cu.unlisted"]));
    await tick();
    expect(ports.opened).toEqual([]);
    readDeviceNames.mockReturnValue(ok(["cu.unlisted", "tty.later"]));
    await tick();
    watch.stop();
    expect(ports.opened).toEqual(["/dev/tty.later"]);
    expect(list).not.toHaveBeenCalled();
  });

  test("macOS scans when a name is removed and when the same name returns", async () => {
    const { list, readDeviceNames, tick } = await darwinWatch(["cu.returning"]);
    readDeviceNames.mockReturnValue(ok([]));
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
    readDeviceNames.mockReturnValue(ok(["cu.returning"]));
    await tick();
    expect(list).toHaveBeenCalledTimes(3);
  });

  test("stopping macOS discovery cancels the timer and ends directory reads", async () => {
    const { watch, list, readDeviceNames, tick } = await darwinWatch();
    await tick();
    expect(readDeviceNames).toHaveBeenCalledTimes(2);
    watch.stop();
    readDeviceNames.mockReturnValue(ok(["cu.after-stop"]));
    await tick();
    expect(readDeviceNames).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(1);
  });

  test("macOS reports a failed read and keeps checking against the last successful read", async () => {
    const { list, failed, readDeviceNames, tick } = await darwinWatch(["cu.first"]);
    const failure: HubError = { kind: "link", origin: "test", message: "directory read failed" };
    readDeviceNames.mockReturnValueOnce(err(failure));
    await tick();
    expect(failed.mock.calls).toEqual([[failure]]);
    expect(list).toHaveBeenCalledTimes(1);
    await tick();
    expect(readDeviceNames).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenCalledTimes(1);
    readDeviceNames.mockReturnValue(ok(["cu.new"]));
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("the bench's lockstep link", () => {
  function setup() {
    const registry = new LinkRegistry();
    const events: HubEvent[] = [];
    registry.listen((e) => events.push(e));
    let now = 0;
    const lockstep = new LockstepLinks(registry, () => now);
    return { registry, events, lockstep, setNow: (t: number) => (now = t) };
  }

  test("messages act only once the bench advances to their time, earliest first", () => {
    const { events, lockstep } = setup();
    lockstep.accept({ type: "frame", link: "gw/usb", at: 20, bytes: "0102" });
    lockstep.accept({ type: "linkUp", link: "gw/usb", kind: "usb", at: 10 });
    lockstep.accept({ type: "frame", link: "gw/usb", at: 30, bytes: "03" });
    expect(lockstep.release(5)).toEqual([]);
    expect(events).toEqual([]);
    expect(lockstep.release(20)).toEqual([10, 20]);
    const link: LinkId = linkId(1);
    expect(events).toEqual([
      { kind: "linkOpened", link, linkKind: "usb", label: "gw/usb" },
      { kind: "frame", link, bytes: Uint8Array.from([1, 2]) },
    ]);
    expect(lockstep.release(30)).toEqual([30]);
    expect(events.at(-1)).toEqual({ kind: "frame", link, bytes: Uint8Array.from([3]) });
  });

  test("the hub's frames are kept with the time they left, for the idle answer, once", () => {
    const { registry, lockstep, setNow } = setup();
    lockstep.accept({ type: "linkUp", link: "siren/net", kind: "network", at: 0 });
    lockstep.release(0);
    setNow(1234);
    expect(registry.send(linkId(1), Uint8Array.from([0x18, 0xff]), sendRef(1)).isOk()).toBe(true);
    expect(lockstep.drainSent()).toEqual([{ link: "siren/net", at: 1234, bytes: "18ff" }]);
    expect(lockstep.drainSent()).toEqual([]);
  });

  test("linkDown closes the link as remote; frames for it are dropped; the hub may close it too", () => {
    const { registry, events, lockstep } = setup();
    lockstep.accept({ type: "linkUp", link: "a", kind: "network", at: 0 });
    lockstep.accept({ type: "linkDown", link: "a", at: 5 });
    lockstep.accept({ type: "frame", link: "a", at: 6, bytes: "01" });
    lockstep.release(10);
    expect(events.map((e) => e.kind)).toEqual(["linkOpened", "linkClosed"]);
    expect(events[1]).toEqual({ kind: "linkClosed", link: linkId(1), reason: "remote" });
    lockstep.accept({ type: "linkUp", link: "b", kind: "usb", at: 11 });
    lockstep.release(11);
    expect(registry.close(linkId(2), "test").isOk()).toBe(true);
    expect(events.at(-1)).toEqual({ kind: "linkClosed", link: linkId(2), reason: "closedByHub" });
  });

  test("a frame on a link the hub closed is counted as closedLink, never lost (D110)", () => {
    const { registry, events, lockstep } = setup();
    lockstep.accept({ type: "linkUp", link: "gw/usb", kind: "usb", at: 0 });
    lockstep.release(0);
    expect(registry.close(linkId(1), "gateway session not proven").isOk()).toBe(true);
    lockstep.accept({ type: "frame", link: "gw/usb", at: 5, bytes: "0102" });
    lockstep.release(5);
    expect(events.at(-1)).toEqual({
      kind: "inputRejected",
      rejection: { source: "frame", link: linkId(1), reason: "closedLink" },
    });
    // The controller's linkDown ends it: later frames are for a link that is gone on both ends.
    lockstep.accept({ type: "linkDown", link: "gw/usb", at: 6 });
    lockstep.accept({ type: "frame", link: "gw/usb", at: 7, bytes: "03" });
    const before = events.length;
    lockstep.release(7);
    expect(events).toHaveLength(before);
  });
});

describe("the link registry", () => {
  function registry() {
    const links = new LinkRegistry();
    const events: HubEvent[] = [];
    links.listen((e) => events.push(e));
    const link = links.open("network", "peer", {
      send: () => ok(undefined),
      close: () => ok(undefined),
    });
    return { links, events, link };
  }

  test("a link is reported closed once, whoever notices first", () => {
    const { links, events, link } = registry();
    links.closed(link, "remote");
    links.closed(link, "error");
    expect(links.close(link, "late").isOk()).toBe(true);
    expect(events.filter((e) => e.kind === "linkClosed")).toEqual([
      { kind: "linkClosed", link, reason: "remote" },
    ]);
  });

  test("no frame is passed on from a closed link", () => {
    const { links, events, link } = registry();
    links.closed(link, "textMessage");
    links.frame(link, Uint8Array.from([1]));
    expect(events.filter((e) => e.kind === "frame")).toEqual([]);
  });
});
