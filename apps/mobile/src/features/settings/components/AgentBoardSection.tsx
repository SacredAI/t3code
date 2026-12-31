import {
  AGENT_BOARD_TITLE,
  AGENT_BOARD_WAKE_CHOICES,
} from "@t3tools/client-runtime/agent-board-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useGT, useMessages } from "gt-react-native";

import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";

/** Which agent board posts wake idle threads, for each selected machine that has a board. */
export function AgentBoardSection(props: {
  readonly targets: ReadonlyArray<SettingsTarget>;
  readonly writable: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "agentBoard update",
    reportFailure: true,
  });
  return props.targets
    .filter(({ serverConfig }) => serverConfig.environment.capabilities.agentBoard === true)
    .map(({ environmentId, label, serverConfig }) => {
      const policy = serverConfig.managedPolicy;
      const managed = isManagedSettingPath(policy, "agentBoard");
      const title = m(AGENT_BOARD_TITLE);
      return (
        <SettingsSection
          key={environmentId}
          title={props.targets.length === 1 ? title : `${title} · ${label}`}
          {...(managed
            ? { footer: gt`Managed by ${{ organization: policy?.organization }}.` }
            : {})}
        >
          {AGENT_BOARD_WAKE_CHOICES.map((choice, index) => (
            <ListChoiceRow
              key={choice.wake}
              label={m(choice.label)}
              description={m(choice.description)}
              selected={serverConfig.settings.agentBoard.wake === choice.wake}
              separated={index > 0}
              disabled={managed || !props.writable.has(environmentId)}
              onPress={() =>
                void updateSettings({
                  environmentId,
                  input: { patch: { agentBoard: { wake: choice.wake } } },
                })
              }
            />
          ))}
        </SettingsSection>
      );
    });
}
