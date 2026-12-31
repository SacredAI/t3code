import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  agentBoardView,
  type AgentBoardMachine,
  type AgentBoardRow,
} from "@t3tools/client-runtime/agent-board-status";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { agentBoardEnvironment } from "../../state/agentBoard.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Note, SettingsPage, TextBlock } from "./controls.tsx";

function MachineRow({ machine }: { readonly machine: AgentBoardMachine }) {
  const theme = useTheme();
  return (
    <GroupedRow
      title={machine.name}
      subtitle={[machine.quiet ? "" : machine.disk, machine.detail].filter(Boolean).join(" · ")}
      {...(machine.lowDisk && !machine.quiet ? { subtitleColor: theme.warningForeground } : {})}
      detail={machine.quiet ? machine.cores : machine.free}
      disabled={machine.quiet}
    />
  );
}

function BoardRow({ row }: { readonly row: AgentBoardRow }) {
  const { thread } = row;
  return (
    <GroupedRow
      title={row.title}
      subtitle={row.detail}
      {...(row.aside === null ? {} : { detail: row.aside })}
      {...(thread === null
        ? {}
        : { chevron: true, onPress: () => openAppLink({ kind: "thread", ...thread }) })}
    />
  );
}

function Board({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const atom = agentBoardEnvironment.status({ environmentId, input: {} });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  const problem =
    result._tag !== "Failure" ? null : (
      <GroupedSection
        problem={
          Cause.hasInterruptsOnly(result.cause)
            ? m(msg("The connection dropped before this finished."))
            : (errorDisplayMessage(Cause.squash(result.cause), m) ?? m(msg("An error occurred.")))
        }
      >
        <GroupedRow icon="arrow.clockwise" title={m(msg("Try again"))} onPress={refresh} />
      </GroupedSection>
    );
  if (status === null) return problem ?? <Note>{m(msg("Loading the board…"))}</Note>;
  const { machines, sections } = agentBoardView(status, [...presentations.keys()], m);
  const [questions, ...rest] = sections.map((section) => (
    <GroupedSection key={section.id} title={section.title}>
      {section.rows.length === 0 ? (
        <TextBlock lines={[section.empty]} />
      ) : (
        section.rows.map((row) => <BoardRow key={row.key} row={row} />)
      )}
    </GroupedSection>
  ));
  return (
    <>
      {problem}
      {questions}
      <GroupedSection title={m(msg("Machines"))}>
        {machines.map((machine) => (
          <MachineRow key={machine.name} machine={machine} />
        ))}
      </GroupedSection>
      {rest}
    </>
  );
}

/** What agents on every machine are doing: read only, with a way into the user's own threads. */
export function AgentBoardScreen() {
  const m = useMessages();
  const environmentId = useAtomValue(environmentPresentations.agentBoardEnvironmentIdAtom);
  return (
    <SettingsPage>
      {environmentId === null ? (
        <Note>{m(msg("None of the connected environments has an agent board."))}</Note>
      ) : (
        <Board environmentId={environmentId} />
      )}
    </SettingsPage>
  );
}
