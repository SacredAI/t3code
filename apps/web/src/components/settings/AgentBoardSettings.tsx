import {
  AGENT_BOARD_RULES,
  AGENT_BOARD_TEAMMATES_DESCRIPTION,
  AGENT_BOARD_TEAMMATES_TITLE,
  AGENT_BOARD_TITLE,
  AGENT_BOARD_WAKE_DESCRIPTION,
  AGENT_BOARD_WAKE_TITLE,
  agentBoardPeople,
  AS_TEAMMATES,
  AS_TEAMMATES_LABEL,
} from "@t3tools/client-runtime/agent-board-settings";
import type { AgentBoardRule } from "@t3tools/contracts/agentBoard";
import { useGT, useMessages } from "gt-react";

import { agentBoardEnvironment } from "../../state/agentBoard";
import { useEnvironmentQuery } from "../../state/query";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

type Choice = AgentBoardRule | typeof AS_TEAMMATES;

function RuleSelect<Value extends Choice>({
  label,
  value,
  choices,
  onChange,
}: {
  readonly label: string;
  /** Null when the selected machines differ. */
  readonly value: Value | null;
  readonly choices: ReadonlyArray<{ readonly rule: Value; readonly label: string }>;
  readonly onChange: (value: Value) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const chosen = choices.find(({ rule }) => rule === value);
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <div className="w-full sm:w-44">
        <SelectTrigger size="sm" aria-label={label}>
          <SelectValue>{chosen === undefined ? gt`Mixed` : m(chosen.label)}</SelectValue>
        </SelectTrigger>
      </div>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {choices.map((choice) => (
          <SelectItem key={choice.rule} hideIndicator value={choice.rule}>
            {m(choice.label)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const PERSON_CHOICES: ReadonlyArray<{ readonly rule: Choice; readonly label: string }> = [
  { rule: AS_TEAMMATES, label: AS_TEAMMATES_LABEL },
  ...AGENT_BOARD_RULES,
];

/** Whose agent board posts wake idle threads, where every selected machine has a board. */
export function AgentBoardSettingsSection() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings().agentBoard;
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const mixed = useScopedSettingsMixed(["agentBoard"]);
  const hidden =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      ({ serverConfig }) => serverConfig?.environment.capabilities.agentBoard !== true,
    );
  const environmentId = hidden ? undefined : connectedEnvironments[0]?.environmentId;
  // Every machine sees the same board, so any of them knows who is on it.
  const board = useEnvironmentQuery(
    environmentId === undefined || !settings.enabled
      ? null
      : agentBoardEnvironment.status({ environmentId, input: {} }),
  );
  if (hidden) return null;
  const teammates = AGENT_BOARD_RULES.find(({ rule }) => rule === settings.teammates);
  return (
    <SettingsSection id="agent-board" title={m(AGENT_BOARD_TITLE)}>
      <SettingsRow
        serverScoped
        {...searchableSetting("agent-board-wake")}
        settingKeys={["agentBoard"]}
        description={
          mixed
            ? gt`The selected machines use different settings. A change here sets all of them.`
            : m(AGENT_BOARD_WAKE_DESCRIPTION)
        }
        control={
          <Switch
            checked={settings.enabled}
            onCheckedChange={(enabled) => updateSettings({ agentBoard: { enabled } })}
            aria-label={m(AGENT_BOARD_WAKE_TITLE)}
          />
        }
      />
      {settings.enabled ? (
        <>
          <SettingsRow
            serverScoped
            title={m(AGENT_BOARD_TEAMMATES_TITLE)}
            description={`${m(AGENT_BOARD_TEAMMATES_DESCRIPTION)} ${
              mixed || teammates === undefined ? "" : m(teammates.description)
            }`.trim()}
            control={
              <RuleSelect
                label={m(AGENT_BOARD_TEAMMATES_TITLE)}
                value={mixed ? null : settings.teammates}
                choices={AGENT_BOARD_RULES}
                onChange={(rule) => updateSettings({ agentBoard: { teammates: rule } })}
              />
            }
          />
          {agentBoardPeople(settings, board.data?.teammates ?? []).map(({ email, name, rule }) => (
            <SettingsRow
              key={email}
              serverScoped
              title={name}
              description={email}
              control={
                <RuleSelect
                  label={gt`Posts from ${{ name }}`}
                  value={mixed ? null : rule}
                  choices={PERSON_CHOICES}
                  onChange={(next) =>
                    updateSettings({
                      agentBoard: { people: { [email]: next === AS_TEAMMATES ? null : next } },
                    })
                  }
                />
              }
            />
          ))}
        </>
      ) : null}
    </SettingsSection>
  );
}
