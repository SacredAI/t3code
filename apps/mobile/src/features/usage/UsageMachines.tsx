import {
  describeMachineLoad,
  selectMachines,
  type MachineLoad,
  type MachineLoadView,
} from "@t3tools/client-runtime/state/machine-load";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { useAppForeground } from "../../lib/appState";
import { machineLoads } from "../../state/machineLoad";
import { useEnvironmentScope } from "../../state/session";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useStartMachineFix } from "./useStartMachineFix";

/** CPU, memory, disk and network on every selected machine, polled while the tab is showing. */
export function UsageMachines(props: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly active: boolean;
  readonly wide: boolean;
}) {
  const gt = useGT();
  const foreground = useAppForeground();
  const all = useAtomValueWhileVisible(machineLoads.loadsAtom, props.active && foreground);
  const machines = selectMachines(all, props.selectedEnvironmentIds);
  if (machines.length === 0) {
    return (
      <Text className="py-16 text-center text-base text-foreground-muted">
        {all.length === 0
          ? gt`Connect an environment to see its machine.`
          : gt`Select an environment to see its machine.`}
      </Text>
    );
  }
  return (
    <View className={cn("gap-3", props.wide && "-mx-1.5 flex-row flex-wrap gap-x-0")}>
      {machines.map((machine) => (
        <View key={machine.environmentId} className={props.wide ? "w-1/2 px-1.5" : undefined}>
          <MachineCard machine={machine} />
        </View>
      ))}
    </View>
  );
}

function MachineCard({ machine }: { readonly machine: MachineLoad }) {
  const m = useMessages();
  const { detail, warning, fixPrompt, gauges, network, note } = describeMachineLoad(
    machine,
    formatBytes,
    m,
  );
  return (
    <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
      <View className="flex-row items-baseline gap-2">
        <Text
          className={cn(
            "shrink text-base font-t3-medium",
            note === null ? "text-foreground" : "text-foreground-muted",
          )}
          numberOfLines={1}
        >
          {machine.label}
        </Text>
        <Text className="text-sm text-foreground-muted">{detail}</Text>
      </View>
      {warning !== null ? (
        <Text
          className={cn(
            "text-sm",
            warning.level === "severe" ? "text-danger-foreground" : "text-warning-foreground",
          )}
        >
          {warning.label}
        </Text>
      ) : null}
      {note !== null ? <Text className="text-sm text-foreground-muted">{note}</Text> : null}
      {gauges.map((gauge) => (
        <MachineGauge key={gauge.kind} gauge={gauge} />
      ))}
      {network !== null ? <MachineNetwork network={network} /> : null}
      {fixPrompt !== null ? <FixMachineButton machine={machine} prompt={fixPrompt} /> : null}
    </View>
  );
}

function FixMachineButton(props: { readonly machine: MachineLoad; readonly prompt: string }) {
  const gt = useGT();
  const startMachineFix = useStartMachineFix();
  const allowed = useEnvironmentScope(props.machine.environmentId, AuthOrchestrationOperateScope);
  const [opening, setOpening] = useState(false);
  if (!allowed) return null;
  return (
    <Button
      label={gt`Fix in a thread`}
      icon="wrench.and.screwdriver"
      size="compact"
      loading={opening}
      onPress={() => {
        setOpening(true);
        void startMachineFix(props.machine, props.prompt).finally(() => setOpening(false));
      }}
    />
  );
}

function MachineGauge({ gauge }: { readonly gauge: MachineLoadView["gauges"][number] }) {
  const { label, value, usedPercent, level } = gauge;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: usedPercent ?? 0, text: value }}
      className="gap-1.5"
    >
      <View className="flex-row justify-between gap-3">
        <Text className="text-sm text-foreground-muted">{label}</Text>
        <Text className="text-sm tabular-nums text-foreground">{value}</Text>
      </View>
      <View className="h-1.5 overflow-hidden rounded-full bg-subtle-strong">
        {usedPercent !== null && usedPercent > 0 ? (
          <View
            className={cn(
              "h-full min-w-1.5 rounded-full",
              level === "severe"
                ? "bg-danger-foreground"
                : level === "elevated"
                  ? "bg-warning-foreground"
                  : "bg-foreground-muted",
            )}
            style={{ width: `${usedPercent}%` }}
          />
        ) : null}
      </View>
    </View>
  );
}

function MachineNetwork({
  network: { label, link, value, spokenValue },
}: {
  readonly network: NonNullable<MachineLoadView["network"]>;
}) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityValue={{ text: link === null ? spokenValue : `${link}, ${spokenValue}` }}
      className="gap-0.5"
    >
      <View className="flex-row justify-between gap-3">
        <Text className="text-sm text-foreground-muted">{label}</Text>
        <Text className="text-sm tabular-nums text-foreground">{value}</Text>
      </View>
      {link !== null ? <Text className="text-xs text-foreground-muted">{link}</Text> : null}
    </View>
  );
}
