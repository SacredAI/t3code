import {
  AGENT_BOARD_TITLE,
  AGENT_BOARD_WAKE_CHOICES,
  AGENT_BOARD_WAKE_TITLE,
} from "@t3tools/client-runtime/agent-board-settings";
import { useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** Which agent board posts wake idle threads, where every selected machine has a board. */
export function AgentBoardSettingsSection() {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const { wake } = useScopedSettings().agentBoard;
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const mixed = useScopedSettingsMixed(["agentBoard"]);
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      ({ serverConfig }) => serverConfig?.environment.capabilities.agentBoard !== true,
    )
  )
    return null;
  const choice = mixed ? undefined : AGENT_BOARD_WAKE_CHOICES.find((entry) => entry.wake === wake);
  return (
    <SettingsSection id="agent-board" title={m(AGENT_BOARD_TITLE)}>
      <SettingsRow
        serverScoped
        {...searchableSetting("agent-board-wake")}
        settingKeys={["agentBoard"]}
        description={
          choice === undefined
            ? gt`The selected machines use different settings.`
            : m(choice.description)
        }
        control={
          <Select
            value={choice?.wake ?? null}
            onValueChange={(chosen) => {
              if (chosen !== null) updateSettings({ agentBoard: { wake: chosen } });
            }}
          >
            <div className="w-full sm:w-40">
              <SelectTrigger size="sm" aria-label={m(AGENT_BOARD_WAKE_TITLE)}>
                <SelectValue>{choice === undefined ? gt`Mixed` : m(choice.label)}</SelectValue>
              </SelectTrigger>
            </div>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {AGENT_BOARD_WAKE_CHOICES.map((entry) => (
                <SelectItem key={entry.wake} hideIndicator value={entry.wake}>
                  {m(entry.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
