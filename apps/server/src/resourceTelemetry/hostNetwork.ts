import type { HostNetworkSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { IPHLPAPI, NativeBinding } from "../process/windowsTcpListeners.ts";

type HostNetworkLink = HostNetworkSnapshot["link"];

/** The default route's interface, with its byte counters so far. */
interface NetworkCounters {
  readonly name: string;
  readonly link: HostNetworkLink;
  readonly receivedBytes: number;
  readonly sentBytes: number;
}

export interface NetworkReading extends NetworkCounters {
  readonly at: number;
}

/** Traffic is null when the two readings cannot be compared, as after a switch to Wi-Fi. */
export function networkBetween(
  before: NetworkReading | null,
  after: NetworkReading | null,
): HostNetworkSnapshot | null {
  if (after === null) return null;
  const comparable =
    before !== null &&
    before.name === after.name &&
    after.at > before.at &&
    after.receivedBytes >= before.receivedBytes &&
    after.sentBytes >= before.sentBytes;
  if (!comparable) return { link: after.link, traffic: null };
  const perSecond = (bytes: number) => Math.round((bytes * 1000) / (after.at - before.at));
  return {
    link: after.link,
    traffic: {
      receivedBytesPerSecond: perSecond(after.receivedBytes - before.receivedBytes),
      sentBytesPerSecond: perSecond(after.sentBytes - before.sentBytes),
    },
  };
}

/** The IPv4 default route's interface in /proc/net/route, lowest metric first. */
function linuxDefaultInterface(route: string): string | null {
  const defaults = route
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[1] === "00000000" && fields[7] === "00000000")
    .sort((a, b) => Number(a[6]) - Number(b[6]));
  return defaults[0]?.[0] ?? null;
}

function linuxCounters(dev: string, name: string) {
  const line = dev.split("\n").find((entry) => entry.trimStart().startsWith(`${name}:`));
  const fields = line
    ?.slice(line.indexOf(":") + 1)
    .trim()
    .split(/\s+/)
    .map(Number);
  const receivedBytes = fields?.[0];
  const sentBytes = fields?.[8];
  return receivedBytes === undefined || sentBytes === undefined
    ? null
    : { receivedBytes, sentBytes };
}

/** Counters in `netstat -bnI`, read from the end: a tunnel's row has no address column. */
export function darwinCounters(netstat: string) {
  const fields = /^.*<Link#\d+>.*$/m.exec(netstat)?.[0].trim().split(/\s+/).map(Number);
  const receivedBytes = fields?.at(-5);
  const sentBytes = fields?.at(-2);
  return Number.isSafeInteger(receivedBytes) && Number.isSafeInteger(sentBytes)
    ? { receivedBytes: receivedBytes!, sentBytes: sentBytes! }
    : null;
}

export function darwinLink(name: string, ports: string, ifconfig: string): HostNetworkLink {
  const wifi = /^Hardware Port: Wi-Fi\nDevice: (\S+)$/m.exec(ports)?.[1];
  if (wifi === name) return { kind: "wifi", mbps: null };
  // Such as `media: autoselect (1000baseT <full-duplex>)` or `(10Gbase-T <full-duplex>)`.
  const speed = /^\s*media: .*\((\d+)(G?)base/im.exec(ifconfig);
  return speed === null
    ? null
    : { kind: "ethernet", mbps: Number(speed[1]) * (speed[2] ? 1000 : 1) };
}

// 192.0.2.1 is reserved for documentation, so it always takes the default route. Asking which
// interface that is only reads the routing table.
const UNROUTED_ADDRESS = Buffer.from([192, 0, 2, 1]).readUInt32LE();
const MIB_IF_ROW2 = {
  bytes: 1352,
  interfaceIndex: 8,
  type: 1128,
  flags: 1152,
  receiveLinkSpeed: 1200,
  inOctets: 1208,
  outOctets: 1280,
} as const;
const HARDWARE_INTERFACE = 1;
const WINDOWS_LINK_KINDS: Partial<Record<number, "ethernet" | "wifi">> = {
  6: "ethernet",
  71: "wifi",
};

function readWindowsNetwork(loaded: typeof import("ffi-rs")): NetworkCounters | null {
  try {
    const { DataType, load } = loaded;
    const index = Buffer.alloc(4);
    const routed = load({
      library: IPHLPAPI,
      funcName: "GetBestInterface",
      retType: DataType.U32,
      paramsType: [DataType.U32, DataType.U8Array],
      paramsValue: [UNROUTED_ADDRESS, index],
    }) as number;
    if (routed !== 0) return null;
    const row = Buffer.alloc(MIB_IF_ROW2.bytes);
    index.copy(row, MIB_IF_ROW2.interfaceIndex);
    const found = load({
      library: IPHLPAPI,
      funcName: "GetIfEntry2",
      retType: DataType.U32,
      paramsType: [DataType.U8Array],
      paramsValue: [row],
    }) as number;
    if (found !== 0) return null;
    // A Hyper-V switch reports itself as Ethernet with a made-up speed.
    const kind =
      (row.readUInt8(MIB_IF_ROW2.flags) & HARDWARE_INTERFACE) === 0
        ? undefined
        : WINDOWS_LINK_KINDS[row.readUInt32LE(MIB_IF_ROW2.type)];
    // An unknown speed is all ones.
    const mbps = Math.round(Number(row.readBigUInt64LE(MIB_IF_ROW2.receiveLinkSpeed)) / 1e6);
    return {
      name: String(index.readUInt32LE()),
      link: kind === undefined ? null : { kind, mbps: mbps > 0 && mbps < 10_000_000 ? mbps : null },
      receivedBytes: Number(row.readBigUInt64LE(MIB_IF_ROW2.inOctets)),
      sentBytes: Number(row.readBigUInt64LE(MIB_IF_ROW2.outOctets)),
    };
  } catch {
    return null;
  }
}

/** Reads the machine's own counters. It sends nothing over the network. */
export const makeReadNetwork = Effect.fn("HostNetwork.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const readFile = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));
  const run = (command: string, args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" })).pipe(
      Effect.timeout("1 second"),
      Effect.orElseSucceed(() => ""),
    );

  const linuxLink = Effect.fnUntraced(function* (name: string) {
    const [uevent, device, speed] = yield* Effect.forEach(
      ["uevent", "device/uevent", "speed"],
      (file) => readFile(`/sys/class/net/${name}/${file}`),
    );
    // Container and VPN interfaces have no device, and some report a made-up speed.
    if (!device) return null;
    const mbps = Number(speed) > 0 ? Number(speed) : null;
    const type = /^DEVTYPE=(\S+)$/m.exec(uevent ?? "")?.[1];
    if (type === "wlan") return { kind: "wifi", mbps } as const;
    return type === undefined ? ({ kind: "ethernet", mbps } as const) : null;
  });

  // Three processes a reading would be wasteful for what changes when a cable is plugged in.
  const darwinInterface = yield* Cache.make({
    capacity: 1,
    timeToLive: "30 seconds",
    lookup: Effect.fnUntraced(function* (_key: "default") {
      const name = /^\s*interface: (\S+)$/m.exec(
        yield* run("/sbin/route", ["-n", "get", "default"]),
      )?.[1];
      if (name === undefined) return null;
      const [ports, ifconfig] = yield* Effect.all(
        [run("/usr/sbin/networksetup", ["-listallhardwareports"]), run("/sbin/ifconfig", [name])],
        { concurrency: "unbounded" },
      );
      return { name, link: darwinLink(name, ports, ifconfig) };
    }),
  });

  const readCounters = Effect.gen(function* () {
    switch (platform) {
      case "linux": {
        const name = linuxDefaultInterface(yield* readFile("/proc/net/route"));
        if (name === null) return null;
        const counters = linuxCounters(yield* readFile("/proc/net/dev"), name);
        return counters && { name, link: yield* linuxLink(name), ...counters };
      }
      case "darwin": {
        const current = yield* Cache.get(darwinInterface, "default");
        if (current === null) return null;
        const counters = darwinCounters(yield* run("/usr/sbin/netstat", ["-bnI", current.name]));
        return counters && { ...current, ...counters };
      }
      case "win32": {
        const loaded = yield* NativeBinding;
        return loaded && readWindowsNetwork(loaded);
      }
      default:
        return null;
    }
  });

  return readCounters.pipe(
    Effect.flatMap((counters) =>
      counters === null
        ? Effect.succeed(null)
        : Clock.currentTimeMillis.pipe(Effect.map((at): NetworkReading => ({ ...counters, at }))),
    ),
    Effect.withSpan("HostNetwork.read"),
  );
});
