import {
  AGENT_BOARD_TITLE,
  AGENT_BOARD_WAKE_CHOICES,
  AGENT_BOARD_WAKE_TITLE,
} from "@t3tools/client-runtime/agent-board-settings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ChoiceMenuRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

/** Which agent board posts wake idle threads on a machine that has a board. */
export function AgentBoardSection(props: {
  readonly environment: SettingsTarget;
  readonly single: boolean;
}) {
  const { environmentId, label, serverConfig } = props.environment;
  const m = useMessages();
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = serverConfig.managedPolicy;
  const managed = isManagedSettingPath(policy, "agentBoard");
  const title = m(AGENT_BOARD_TITLE);
  return (
    <GroupedSection
      separated
      title={props.single ? title : `${title} · ${label}`}
      {...(managed
        ? { footer: m(msg`Managed by ${{ organization: policy?.organization }}.`) }
        : {})}
    >
      <ChoiceMenuRow
        label={m(AGENT_BOARD_WAKE_TITLE)}
        options={AGENT_BOARD_WAKE_CHOICES.map((choice) => ({
          id: choice.wake,
          title: choice.label,
          description: choice.description,
        }))}
        selected={serverConfig.settings.agentBoard.wake}
        disabled={managed || !writable}
        onSelect={(wake) =>
          void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
            environmentId,
            input: { patch: { agentBoard: { wake } } },
          })
        }
      />
    </GroupedSection>
  );
}
