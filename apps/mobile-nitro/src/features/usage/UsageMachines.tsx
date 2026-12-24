import {
  describeMachineLoad,
  type MachineLoad,
  type MachineLoadView,
} from "@t3tools/client-runtime/state/machine-load";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useStartMachineFix } from "./useStartMachineFix.ts";

export function MachineCard({ machine }: { readonly machine: MachineLoad }) {
  const theme = useTheme();
  const m = useMessages();
  const { detail, warning, fixPrompt, gauges, network, note } = describeMachineLoad(
    machine,
    formatBytes,
    m,
  );
  return (
    <View layout={{ paddingTop: 12 }}>
      <View
        layout={{ gap: 12, padding: 16 }}
        style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            fontSize={16}
            fontWeight="medium"
            color={note === null ? theme.foreground : theme.secondary}
            numberOfLines={1}
            layout={{ flexShrink: 1 }}
          >
            {machine.label}
          </Text>
          <Text fontSize={14} color={theme.secondary}>
            {detail}
          </Text>
        </View>
        {warning === null ? null : (
          <Text
            fontSize={14}
            color={warning.level === "severe" ? theme.danger : theme.warningForeground}
          >
            {warning.label}
          </Text>
        )}
        {note === null ? null : (
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {note}
          </Text>
        )}
        {gauges.map((gauge) => (
          <MachineGauge key={gauge.kind} gauge={gauge} />
        ))}
        {network === null ? null : <MachineNetwork network={network} />}
        {fixPrompt === null ? null : (
          <FixMachineButton environmentId={machine.environmentId} prompt={fixPrompt} />
        )}
      </View>
    </View>
  );
}

function FixMachineButton(props: {
  readonly environmentId: EnvironmentId;
  readonly prompt: string;
}) {
  const m = useMessages();
  const startMachineFix = useStartMachineFix();
  const allowed = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const [opening, setOpening] = useState(false);
  if (!allowed) return null;
  return (
    <Button
      label={m(msg("Fix in a thread"))}
      icon="wrench.and.screwdriver"
      compact
      disabled={opening}
      onPress={() => {
        setOpening(true);
        void startMachineFix(props.environmentId, props.prompt).finally(() => setOpening(false));
      }}
    />
  );
}

function MachineGauge({ gauge }: { readonly gauge: MachineLoadView["gauges"][number] }) {
  const theme = useTheme();
  const { label, value, usedPercent, level } = gauge;
  const fill =
    level === "severe"
      ? theme.danger
      : level === "elevated"
        ? theme.warningForeground
        : theme.secondary;
  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <Text fontSize={14} color={theme.secondary}>
          {label}
        </Text>
        <Text fontSize={14} color={theme.foreground}>
          {value}
        </Text>
      </View>
      <View
        layout={{ height: 6, flexDirection: "row", overflow: "hidden" }}
        style={{ background: theme.subtle, cornerRadius: 3 }}
      >
        {usedPercent === null || usedPercent === 0 ? null : (
          <View
            layout={{ width: `${usedPercent}%`, minWidth: 6 }}
            style={{ background: fill, cornerRadius: 3 }}
          />
        )}
      </View>
    </View>
  );
}

function MachineNetwork({
  network: { label, link, value },
}: {
  readonly network: NonNullable<MachineLoadView["network"]>;
}) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 2 }}>
      <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <Text fontSize={14} color={theme.secondary}>
          {label}
        </Text>
        <Text fontSize={14} color={theme.foreground}>
          {value}
        </Text>
      </View>
      {link === null ? null : (
        <Text fontSize={12} color={theme.secondary}>
          {link}
        </Text>
      )}
    </View>
  );
}
