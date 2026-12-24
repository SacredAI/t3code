import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentPlatform } from "@t3tools/contracts/environment";
import {
  HOST_PRESSURE_KINDS,
  type HostNetworkSnapshot,
  type HostPressure,
  type HostPressureKind,
  type HostPressureLevel,
  type HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, part, plural, type M } from "gt-i18n";

import {
  connectionStatusText,
  connectionStatusTitle,
  type EnvironmentConnectionPresentation,
  type EnvironmentPresentation,
} from "../connection/presentation.ts";
import { percentOf, summarizeHostStorage } from "../hostStorage.ts";
import { availableScratchWorkspaceRoot } from "../operations/projects.ts";
import { executeAtomQuery } from "./runtime.ts";
import type { createServerEnvironmentAtoms } from "./server.ts";

type MachineReading =
  | {
      readonly status: "disconnected";
      readonly connection: EnvironmentConnectionPresentation;
    }
  | { readonly status: "loading" | "unavailable" }
  | {
      readonly status: "ready";
      readonly snapshot: HostResourcesSnapshot;
      readonly pressure: HostPressure | undefined;
      /** Whether a thread without a project can start there. */
      readonly offersScratch: boolean;
    };

/** One connected environment's machine, as the Machines tab lists it. */
export type MachineLoad = MachineReading & {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly os: ExecutionEnvironmentPlatform["os"] | null;
};

function readMachine(
  { connection, serverConfig }: Pick<EnvironmentPresentation, "connection" | "serverConfig">,
  read: () => AsyncResult.AsyncResult<HostResourcesSnapshot, unknown>,
  pressure: HostPressure | undefined,
): MachineReading {
  if (connection.phase !== "connected") return { status: "disconnected", connection };
  const result = read();
  switch (result._tag) {
    case "Initial":
      return { status: "loading" };
    case "Failure":
      return { status: "unavailable" };
    case "Success":
      return {
        status: "ready",
        snapshot: result.value,
        pressure,
        offersScratch: availableScratchWorkspaceRoot(connection.phase, serverConfig) !== null,
      };
  }
}

/** Every environment's machine. Each connected one is polled while the list is mounted. */
export function createMachineLoads({
  presentationsAtom,
  serverConfigsAtom,
  liveHostResources,
}: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly serverConfigsAtom: Atom.Atom<
    ReadonlyMap<EnvironmentId, Pick<ServerConfig, "hostPressure">>
  >;
  readonly liveHostResources: ReturnType<typeof createServerEnvironmentAtoms>["liveHostResources"];
}) {
  const reading = (environmentId: EnvironmentId) => liveHostResources({ environmentId, input: {} });
  const loadsAtom = Atom.make((get): ReadonlyArray<MachineLoad> => {
    const configs = get(serverConfigsAtom);
    return Array.from(get(presentationsAtom), ([environmentId, presentation]) => ({
      environmentId,
      label: presentation.entry.target.label,
      os: presentation.serverConfig?.environment.platform.os ?? null,
      ...readMachine(
        presentation,
        () => get(reading(environmentId)),
        configs.get(environmentId)?.hostPressure,
      ),
    }));
  }).pipe(Atom.withLabel("machine-loads"));
  return {
    loadsAtom,
    /** Samples the selected connected machines now. A failed read shows on its own machine. */
    refresh: (
      registry: AtomRegistry.AtomRegistry,
      selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
    ) =>
      Promise.all(
        selectMachines(registry.get(loadsAtom), selectedEnvironmentIds)
          .filter(({ status }) => status !== "disconnected")
          .map(({ environmentId }) =>
            executeAtomQuery(registry, reading(environmentId), {
              reportFailure: false,
              refresh: true,
            }),
          ),
      ),
  };
}

export function selectMachines(
  machines: ReadonlyArray<MachineLoad>,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
): ReadonlyArray<MachineLoad> {
  return selectedEnvironmentIds === null
    ? machines
    : machines.filter(({ environmentId }) => selectedEnvironmentIds.has(environmentId));
}

const OS_LABEL: Partial<Record<ExecutionEnvironmentPlatform["os"], string>> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

const WARNING_LABEL: Record<HostPressureKind, string> = {
  memory: msg("Low on memory"),
  disk: msg("Low disk space"),
  cpu: msg("High CPU load"),
  io: msg("Disk I/O waits"),
};

interface MachineGauge {
  readonly kind: "cpu" | "memory" | "disk";
  readonly label: string;
  readonly value: string;
  /** Null draws an empty bar: there is no reading. */
  readonly usedPercent: number | null;
  readonly level: HostPressureLevel;
}

/** Traffic has no limit to measure against, so it is text and never a warning. */
interface MachineNetwork {
  readonly label: string;
  /** Such as `Ethernet · 1 Gbps`. */
  readonly link: string | null;
  /** Such as `↓ 285 Mbps  ↑ 2 Mbps`. */
  readonly value: string;
  /** The value for a screen reader. */
  readonly spokenValue: string;
}

export interface MachineLoadView {
  /** Such as `macOS · 12 CPUs`. */
  readonly detail: string;
  readonly warning: { readonly label: string; readonly level: "elevated" | "severe" } | null;
  readonly gauges: ReadonlyArray<MachineGauge>;
  /** Null without gauges, or when an older server does not report it. */
  readonly network: MachineNetwork | null;
  /** What to ask an agent there; null while the machine is calm or cannot start the thread. */
  readonly fixPrompt: string | null;
  /** Why there are no gauges. */
  readonly note: string | null;
}

const STATUS_LABEL = {
  none: msg({ context: "machine status" })`Okay`,
  elevated: msg({ context: "machine status" })`Warning`,
  severe: msg({ context: "machine status" })`Critical`,
};

const NO_READING = "–";

const LINK_LABEL = {
  ethernet: msg({ context: "network link type" })`Ethernet`,
  wifi: msg({ context: "network link type" })`Wi-Fi`,
};

function formatMbps(mbps: number, resolve: M): string {
  const rounded = Math.round(mbps);
  if (rounded >= 1000) {
    const rate = Number((rounded / 1000).toFixed(1));
    return resolve(msg({ context: "network speed" })`${{ rate }} Gbps`);
  }
  const rate = mbps > 0 && mbps < 1 ? "<1" : rounded;
  return resolve(msg({ context: "network speed" })`${{ rate }} Mbps`);
}

function describeNetwork(network: HostNetworkSnapshot | null, resolve: M): MachineNetwork {
  const label = resolve(msg({ context: "machine load row label" })`Network`);
  const link = network?.link ?? null;
  const traffic = network?.traffic ?? null;
  const linkLabel = link === null ? null : resolve(LINK_LABEL[link.kind]);
  const down = traffic && formatMbps((traffic.receivedBytesPerSecond * 8) / 1e6, resolve);
  const up = traffic && formatMbps((traffic.sentBytesPerSecond * 8) / 1e6, resolve);
  return {
    label,
    link:
      linkLabel === null || !link?.mbps
        ? linkLabel
        : `${linkLabel} · ${formatMbps(link.mbps, resolve)}`,
    value: traffic === null ? NO_READING : `↓ ${down}  ↑ ${up}`,
    spokenValue:
      down === null || up === null
        ? NO_READING
        : resolve(msg({ context: "network traffic" })`Down ${{ down }}, up ${{ up }}`),
  };
}

/** What strains the machine most, or null while it is calm. */
function pressureWarning(pressure: HostPressure | undefined, resolve: M) {
  const strained = (level: HostPressureLevel) =>
    HOST_PRESSURE_KINDS.find((kind) => pressure?.[kind] === level);
  const severe = strained("severe");
  const kind = severe ?? strained("elevated");
  if (kind === undefined) return null;
  return {
    label: resolve(WARNING_LABEL[kind]),
    level: severe === undefined ? ("elevated" as const) : ("severe" as const),
  };
}

export interface MachineStatus {
  readonly label: string;
  readonly level: HostPressureLevel;
  /** Null when the label says it all. */
  readonly reason: string | null;
}

/** One word for how a machine is doing, from what its server already streams. */
export function describeMachineStatus(
  { connection, serverConfig }: Pick<EnvironmentPresentation, "connection" | "serverConfig">,
  pressure: HostPressure | undefined,
  resolve: M,
): MachineStatus {
  if (connection.phase === "connecting" || (connection.phase === "connected" && !serverConfig)) {
    return { label: resolve(msg("Connecting...")), level: "none", reason: null };
  }
  if (connection.phase !== "connected") {
    return {
      label: resolve(msg({ context: "connection status" })`Offline`),
      level: "none",
      reason: connectionStatusTitle(connection, resolve),
    };
  }
  // A calm server's config holds no pressure, so only the capability tells calm from unknown.
  if (serverConfig?.environment.capabilities.hostPressure !== true) {
    return {
      label: NO_READING,
      level: "none",
      reason: resolve(msg("Could not read this machine’s load.")),
    };
  }
  const warning = pressureWarning(pressure, resolve);
  return {
    label: resolve(STATUS_LABEL[warning?.level ?? "none"]),
    level: warning?.level ?? "none",
    reason: warning?.label ?? null,
  };
}

/** A machine that stopped answering is offline here; Settings has the transport error. */
function disconnectedNote(connection: EnvironmentConnectionPresentation, resolve: M): string {
  return connection.phase === "reconnecting" &&
    connection.error !== null &&
    connection.awaitingApproval !== true
    ? resolve(msg({ context: "connection status" })`Offline`)
    : connectionStatusText(connection, resolve);
}

/** Stays English, like every agent prompt. */
function machineFixPrompt(
  label: string,
  snapshot: HostResourcesSnapshot,
  pressure: HostPressure | undefined,
  formatBytes: (bytes: number) => string,
): string | null {
  const problems = HOST_PRESSURE_KINDS.filter((kind) => (pressure?.[kind] ?? "none") !== "none");
  if (problems.length === 0) return null;
  const diskFree = pressure?.diskFreeBytes ?? null;
  const readings: Record<HostPressureKind, string> = {
    memory: `Low on memory: ${formatBytes(snapshot.availableMemoryBytes)} of ${formatBytes(snapshot.totalMemoryBytes)} available.`,
    disk: `Low disk space${diskFree === null ? "" : `: ${formatBytes(diskFree)} free`}.`,
    cpu: "High CPU load: tasks are waiting for a free CPU.",
    io: "Disk I/O waits: tasks are waiting for disk reads or writes.",
  };
  return [
    `${label}, the machine this thread runs on, needs attention:\n${problems.map((kind) => `- ${readings[kind]}`).join("\n")}`,
    "Look across the whole machine, not only T3 Code, then find the cause and fix it. You may clear caches and build output that can be rebuilt and that nothing is using. Ask me before you delete anything else, remove a worktree, or stop a process or another agent.",
    "When you finish, tell me what you changed and the readings before and after.",
  ].join("\n\n");
}

/** A machine's card in the reader's language, the same on every client. */
export function describeMachineLoad(
  machine: MachineLoad,
  formatBytes: (bytes: number) => string,
  resolve: M,
): MachineLoadView {
  const os = machine.os === null ? undefined : OS_LABEL[machine.os];
  const cpu = resolve(msg({ context: "machine load row label" })`CPU`);
  const memory = resolve(msg({ context: "machine load row label" })`Memory`);
  const disk = resolve(msg({ context: "machine load row label" })`Disk`);
  switch (machine.status) {
    case "disconnected":
    case "unavailable":
      return {
        detail: os ?? "",
        warning: null,
        fixPrompt: null,
        gauges: [],
        network: null,
        note:
          machine.status === "disconnected"
            ? disconnectedNote(machine.connection, resolve)
            : resolve(msg("Could not read this machine’s load.")),
      };
    case "loading": {
      const pending = { value: NO_READING, usedPercent: null, level: "none" } as const;
      return {
        detail: os ?? "",
        warning: null,
        fixPrompt: null,
        gauges: [
          { kind: "cpu", label: cpu, ...pending },
          { kind: "memory", label: memory, ...pending },
          { kind: "disk", label: disk, ...pending },
        ],
        network: describeNetwork(null, resolve),
        note: null,
      };
    }
    case "ready": {
      const { snapshot, pressure } = machine;
      const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
      const storage = summarizeHostStorage(snapshot)?.primary;
      const cpus = resolve(
        msg`${plural(
          { count: snapshot.cpuCount },
          {
            one: part`${{ count: snapshot.cpuCount }} CPU`,
            other: part`${{ count: snapshot.cpuCount }} CPUs`,
          },
        )}`,
      );
      return {
        detail: os === undefined ? cpus : `${os} · ${cpus}`,
        warning: pressureWarning(pressure, resolve),
        fixPrompt: machine.offersScratch
          ? machineFixPrompt(machine.label, snapshot, pressure, formatBytes)
          : null,
        gauges: [
          {
            kind: "cpu",
            label: cpu,
            value:
              snapshot.cpuUtilization === null
                ? NO_READING
                : `${percentOf(snapshot.cpuUtilization)}%`,
            usedPercent:
              snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization),
            level: pressure?.cpu ?? "none",
          },
          {
            kind: "memory",
            label: memory,
            value: `${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`,
            usedPercent:
              snapshot.totalMemoryBytes > 0
                ? percentOf(usedMemory / snapshot.totalMemoryBytes)
                : null,
            level: pressure?.memory ?? "none",
          },
          {
            kind: "disk",
            label: disk,
            value:
              storage === undefined
                ? NO_READING
                : resolve(
                    msg({
                      context: "disk space",
                    })`${{ free: formatBytes(storage.freeBytes) }} free`,
                  ),
            usedPercent: storage?.usedPercent ?? null,
            level: pressure?.disk ?? "none",
          },
        ],
        network: snapshot.network === undefined ? null : describeNetwork(snapshot.network, resolve),
        note: null,
      };
    }
  }
}
