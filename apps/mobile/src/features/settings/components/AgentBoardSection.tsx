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
import type { AgentBoardRule } from "@t3tools/contracts/agentBoard";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";

import { agentBoardEnvironment } from "../../../state/agentBoard";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";
import { SettingsSelectRow } from "./SettingsSelectRow";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

type Choice = AgentBoardRule | typeof AS_TEAMMATES;

const PERSON_CHOICES: ReadonlyArray<{ readonly rule: Choice; readonly label: string }> = [
  { rule: AS_TEAMMATES, label: AS_TEAMMATES_LABEL },
  ...AGENT_BOARD_RULES,
];

function RuleRow<Value extends Choice>(props: {
  readonly label: string;
  readonly value: Value;
  readonly choices: ReadonlyArray<{ readonly rule: Value; readonly label: string }>;
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}) {
  const m = useMessages();
  const chosen = props.choices.find(({ rule }) => rule === props.value);
  return (
    <SettingsSelectRow
      borderTop
      label={props.label}
      value={chosen === undefined ? "" : m(chosen.label)}
      disabled={props.disabled}
      actions={props.choices.map(({ rule, label }) => ({
        id: rule,
        title: m(label),
        state: rule === props.value ? "on" : "off",
      }))}
      onSelect={(id) => {
        const next = props.choices.find(({ rule }) => rule === id);
        if (next !== undefined) props.onChange(next.rule);
      }}
    />
  );
}

function MachineSection(props: {
  readonly target: SettingsTarget;
  readonly title: string;
  readonly writable: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, serverConfig } = props.target;
  const settings = serverConfig.settings.agentBoard;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "agentBoard update",
    reportFailure: true,
  });
  const board = useEnvironmentQuery(
    settings.enabled ? agentBoardEnvironment.status({ environmentId, input: {} }) : null,
  );
  const policy = serverConfig.managedPolicy;
  const managed = isManagedSettingPath(policy, "agentBoard");
  const disabled = managed || !props.writable;
  const update = (agentBoard: NonNullable<ServerSettingsPatch["agentBoard"]>) =>
    void updateSettings({ environmentId, input: { patch: { agentBoard } } });
  return (
    <SettingsSection
      title={props.title}
      {...(managed ? { footer: gt`Managed by ${{ organization: policy?.organization }}.` } : {})}
    >
      <SettingsSwitchRow
        label={m(AGENT_BOARD_WAKE_TITLE)}
        subtitle={m(AGENT_BOARD_WAKE_DESCRIPTION)}
        value={settings.enabled}
        disabled={disabled}
        onValueChange={(enabled) => update({ enabled })}
      />
      {settings.enabled ? (
        <>
          <RuleRow
            label={m(AGENT_BOARD_TEAMMATES_TITLE)}
            value={settings.teammates}
            choices={AGENT_BOARD_RULES}
            disabled={disabled}
            onChange={(teammates) => update({ teammates })}
          />
          {agentBoardPeople(settings, board.data?.teammates ?? []).map(({ email, name, rule }) => (
            <RuleRow
              key={email}
              label={name}
              value={rule}
              choices={PERSON_CHOICES}
              disabled={disabled}
              onChange={(next) =>
                update({ people: { [email]: next === AS_TEAMMATES ? null : next } })
              }
            />
          ))}
        </>
      ) : null}
    </SettingsSection>
  );
}

/** Whose agent board posts wake idle threads, for each selected machine that has a board. */
export function AgentBoardSection(props: {
  readonly targets: ReadonlyArray<SettingsTarget>;
  readonly writable: ReadonlySet<EnvironmentId>;
}) {
  const m = useMessages();
  const title = m(AGENT_BOARD_TITLE);
  return props.targets
    .filter(({ serverConfig }) => serverConfig.environment.capabilities.agentBoard === true)
    .map((target) => (
      <MachineSection
        key={target.environmentId}
        target={target}
        title={props.targets.length === 1 ? title : `${title} · ${target.label}`}
        writable={props.writable.has(target.environmentId)}
      />
    ));
}
