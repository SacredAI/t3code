import {
  describeMachineLoad,
  type MachineLoad,
  type MachineLoadView,
} from "@t3tools/client-runtime/state/machine-load";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useTheme } from "../../ui/theme.ts";

export function MachineCard({ machine }: { readonly machine: MachineLoad }) {
  const theme = useTheme();
  const m = useMessages();
  const { detail, warning, gauges, note } = describeMachineLoad(machine, formatBytes, m);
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
      </View>
    </View>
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
