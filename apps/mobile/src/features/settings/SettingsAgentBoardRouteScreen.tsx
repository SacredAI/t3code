import { useAtomValue } from "@effect/atom-react";
import {
  agentBoardView,
  type AgentBoardMachine,
  type AgentBoardRow,
} from "@t3tools/client-runtime/agent-board-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { agentBoardEnvironment } from "../../state/agentBoard";
import { useEnvironments } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function MachineRow({ machine }: { readonly machine: AgentBoardMachine }) {
  return (
    <ListRowLayout
      label={machine.name}
      description={[machine.quiet ? "" : machine.disk, machine.detail].filter(Boolean).join(" · ")}
      descriptionTone={machine.lowDisk && !machine.quiet ? "warning" : "muted"}
      detail={machine.quiet ? machine.cores : machine.free}
      dimmed={machine.quiet}
    />
  );
}

function BoardRow({ row }: { readonly row: AgentBoardRow }) {
  const openDetail = useOpenWorkspaceDetail();
  const { thread } = row;
  const content = {
    label: row.title,
    description: row.detail,
    ...(row.aside === null ? {} : { detail: row.aside }),
  };
  return thread === null ? (
    <ListRowLayout {...content} />
  ) : (
    <ListRow
      {...content}
      onPress={() =>
        openDetail({
          name: "Thread",
          params: {
            environmentId: String(thread.environmentId),
            threadId: String(thread.threadId),
          },
        })
      }
    />
  );
}

function Board({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const status = useEnvironmentQuery(agentBoardEnvironment.status({ environmentId, input: {} }));
  const problem =
    status.error === null ? null : (
      <SettingsSection problem={status.error}>
        <ListActionRow icon="arrow.clockwise" label={gt`Try again`} onPress={status.refresh} />
      </SettingsSection>
    );
  if (status.data === null) {
    return (
      problem ?? (
        <View className="items-center px-6 py-8">
          <AppActivityIndicator />
        </View>
      )
    );
  }
  const { machines, sections } = agentBoardView(
    status.data,
    environments.map((environment) => environment.environmentId),
    m,
  );
  const [questions, ...rest] = sections.map((section) => (
    <SettingsSection key={section.id} title={section.title}>
      {section.rows.length === 0 ? (
        <Text className="px-4 py-4 text-foreground-muted">{section.empty}</Text>
      ) : (
        section.rows.map((row) => <BoardRow key={row.key} row={row} />)
      )}
    </SettingsSection>
  ));
  return (
    <>
      {problem}
      {questions}
      <SettingsSection title={gt`Machines`}>
        {machines.map((machine) => (
          <MachineRow key={machine.name} machine={machine} />
        ))}
      </SettingsSection>
      {rest}
    </>
  );
}

/** What agents on every machine are doing: read only, with a way into the user's own threads. */
export function SettingsAgentBoardRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentId = useAtomValue(environmentPresentations.agentBoardEnvironmentIdAtom);
  return (
    <SettingsScreen title={gt`Agent board`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {environmentId === null ? (
          <Text className="px-4 py-8 text-center text-foreground-muted">
            {gt`None of the connected environments has an agent board.`}
          </Text>
        ) : (
          <Board environmentId={environmentId} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
