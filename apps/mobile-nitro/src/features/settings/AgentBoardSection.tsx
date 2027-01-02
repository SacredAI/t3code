import { useAtomValue } from "@effect/atom-react";
import {
  AGENT_BOARD_RULES,
  AGENT_BOARD_TEAMMATES_TITLE,
  AGENT_BOARD_TITLE,
  AGENT_BOARD_WAKE_DESCRIPTION,
  AGENT_BOARD_WAKE_TITLE,
  agentBoardPeople,
  AS_TEAMMATES,
  AS_TEAMMATES_LABEL,
} from "@t3tools/client-runtime/agent-board-settings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { AgentBoardRule } from "@t3tools/contracts/agentBoard";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { agentBoardEnvironment } from "../../state/agentBoard.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ChoiceMenuRow, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

const RULES = AGENT_BOARD_RULES.map(({ rule, label, description }) => ({
  id: rule,
  title: label,
  description,
}));
const PERSON_RULES: ReadonlyArray<{
  readonly id: AgentBoardRule | typeof AS_TEAMMATES;
  readonly title: string;
  readonly description?: string;
}> = [{ id: AS_TEAMMATES, title: AS_TEAMMATES_LABEL }, ...RULES];

/** A person for each teammate on the board and each one with a rule already. */
function PeopleRows(props: {
  readonly environment: SettingsTarget;
  readonly disabled: boolean;
  readonly onChange: (email: string, rule: AgentBoardRule | null) => void;
}) {
  const { environmentId, serverConfig } = props.environment;
  const board = useAtomValue(agentBoardEnvironment.status({ environmentId, input: {} }));
  const teammates = AsyncResult.getOrElse(board, () => null)?.teammates ?? [];
  return agentBoardPeople(serverConfig.settings.agentBoard, teammates).map(
    ({ email, name, rule }) => (
      <ChoiceMenuRow
        key={email}
        label={name}
        options={PERSON_RULES}
        selected={rule}
        disabled={props.disabled}
        onSelect={(next) => props.onChange(email, next === AS_TEAMMATES ? null : next)}
      />
    ),
  );
}

/** Whose agent board posts wake idle threads on a machine that has a board. */
export function AgentBoardSection(props: {
  readonly environment: SettingsTarget;
  readonly single: boolean;
}) {
  const { environmentId, label, serverConfig } = props.environment;
  const m = useMessages();
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = serverConfig.managedPolicy;
  const managed = isManagedSettingPath(policy, "agentBoard");
  const disabled = managed || !writable;
  const title = m(AGENT_BOARD_TITLE);
  const settings = serverConfig.settings.agentBoard;
  const update = (agentBoard: NonNullable<ServerSettingsPatch["agentBoard"]>) =>
    void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch: { agentBoard } },
    });
  return (
    <GroupedSection
      separated
      title={props.single ? title : `${title} · ${label}`}
      {...(managed
        ? { footer: m(msg`Managed by ${{ organization: policy?.organization }}.`) }
        : {})}
    >
      <ToggleRow
        title={m(AGENT_BOARD_WAKE_TITLE)}
        description={m(AGENT_BOARD_WAKE_DESCRIPTION)}
        value={settings.enabled}
        disabled={disabled}
        onChange={(enabled) => update({ enabled })}
      />
      {settings.enabled ? (
        <ChoiceMenuRow
          label={m(AGENT_BOARD_TEAMMATES_TITLE)}
          options={RULES}
          selected={settings.teammates}
          disabled={disabled}
          onSelect={(teammates) => update({ teammates })}
        />
      ) : null}
      {settings.enabled ? (
        <PeopleRows
          environment={props.environment}
          disabled={disabled}
          onChange={(email, rule) => update({ people: { [email]: rule } })}
        />
      ) : null}
    </GroupedSection>
  );
}
