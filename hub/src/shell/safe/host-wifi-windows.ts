/** Win32 system paths, code-page decoding, and Ethernet status for the host Wi-Fi tools. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { win32 } from "node:path";
import { err, ok, Result } from "neverthrow";

export type WindowsLink = "wifi" | "cable" | "none";

const KERNEL = {
  GetSystemDirectoryW: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
  GetConsoleOutputCP: { args: [], returns: FFIType.u32 },
  MultiByteToWideChar: {
    args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32],
    returns: FFIType.i32,
  },
} as const;

const ADAPTERS = {
  GetAdaptersAddresses: {
    args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.u32,
  },
} as const;

let kernel: ReturnType<typeof dlopen<typeof KERNEL>>["symbols"] | undefined;
let adapters: ReturnType<typeof dlopen<typeof ADAPTERS>>["symbols"] | undefined;

/** Resolves a system executable without the calling user's path or environment. */
export function windowsSystemTool(relativePath: string): Result<string, "toolFailed"> {
  return Result.fromThrowable(
    () => {
      kernel ??= dlopen("kernel32.dll", KERNEL).symbols;
      const path = new Uint16Array(32_768);
      const length = kernel.GetSystemDirectoryW(path, path.length);
      if (length === 0 || length >= path.length) return undefined;
      return win32.join(Buffer.from(path.buffer, 0, 2 * length).toString("utf16le"), relativePath);
    },
    () => "toolFailed" as const,
  )().andThen((path) => (path === undefined ? err("toolFailed" as const) : ok(path)));
}

/** Decodes netsh output using its console output code page, or OEM when there is no console. */
export function windowsCommandText(bytes: Uint8Array): Result<string, "toolFailed"> {
  return Result.fromThrowable(
    () => {
      if (bytes.length === 0) return "";
      if (bytes[0] === 0xff && bytes[1] === 0xfe)
        return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      kernel ??= dlopen("kernel32.dll", KERNEL).symbols;
      const output = new Uint16Array(bytes.length);
      const codePage = kernel.GetConsoleOutputCP() || 1; // CP_OEMCP
      const length = kernel.MultiByteToWideChar(
        codePage,
        0x8,
        bytes,
        bytes.length,
        output,
        output.length,
      );
      return length > 0 ? Buffer.from(output.buffer, 0, 2 * length).toString("utf16le") : undefined;
    },
    () => "toolFailed" as const,
  )().andThen((value) => (value === undefined ? err("toolFailed" as const) : ok(value)));
}

/** Disambiguates an up Ethernet adapter from a Wi-Fi link netsh could not read. */
export function windowsLinkState(): Result<WindowsLink, "toolFailed"> {
  return Result.fromThrowable(
    (): WindowsLink | undefined => {
      adapters ??= dlopen("iphlpapi.dll", ADAPTERS).symbols;
      const size = Uint32Array.of(15_000);
      let data = new Uint8Array(size[0] ?? 0);
      const flags = 0xf; // Skip unicast, anycast, multicast and DNS server addresses.
      let status = adapters.GetAdaptersAddresses(0, flags, null, data, size);
      if (status === 111 && size[0] !== undefined && size[0] <= 1_000_000) {
        data = new Uint8Array(size[0]);
        status = adapters.GetAdaptersAddresses(0, flags, null, data, size);
      }
      if (status === 232) return "none"; // ERROR_NO_DATA
      if (status !== 0) return undefined;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const base = BigInt(ptr(data));
      // IP_ADAPTER_ADDRESSES_LH on Windows x64: Next at 8, IfType at 100, OperStatus at 104.
      let offset = 0;
      let cable = false;
      // Each linked adapter occupies at least this much of the allocated buffer.
      for (let count = 0; count < data.length / 108; count++) {
        if (offset + 108 > data.length || view.getUint32(offset, true) < 108) break;
        if (view.getUint32(offset + 104, true) === 1) {
          // IfOperStatusUp
          const type = view.getUint32(offset + 100, true);
          if (type === 71) return "wifi"; // IF_TYPE_IEEE80211
          if (type === 6) cable = true; // IF_TYPE_ETHERNET_CSMACD
        }
        const next = view.getBigUint64(offset + 8, true);
        if (next === 0n) return cable ? "cable" : "none";
        const relative = next - base;
        if (relative < 0n || relative === BigInt(offset) || relative >= BigInt(data.length)) break;
        offset = Number(relative);
      }
      return undefined;
    },
    () => "toolFailed" as const,
  )().andThen((value) => (value === undefined ? err("toolFailed" as const) : ok(value)));
}
