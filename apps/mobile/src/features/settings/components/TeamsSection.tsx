import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  runTeamsSignIn,
  TEAMS_DESCRIPTION,
  TEAMS_TITLE,
  teamsSenderNote,
  teamsSenders,
  type TeamsSignInState,
} from "@t3tools/client-runtime/teams-settings";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import * as Clipboard from "expo-clipboard";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Menu } from "../../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useLinkedEnvironments } from "../../../state/peerLinks";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { teamsEnvironment } from "../../../state/teams";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";

const OFF = "off";

/** Which machine an environment's agents send Microsoft Teams messages from, and its sign-in. */
export function TeamsSection(props: {
  readonly target: SettingsTarget;
  readonly title: (title: string) => string;
  /** Teams is environment-wide, like the other settings a project can't change. */
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props.target;
  const { settings, managedPolicy } = props.target.serverConfig;
  const { sendFrom } = settings.teams;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSignIn =
    useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const start = useAtomCommand(teamsEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(teamsEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(teamsEnvironment.cancelSignIn, { reportFailure: false });
  const signOut = useAtomCommand(teamsEnvironment.signOut);
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const senders = teamsSenders(
    { environmentId, sendFrom, linkedEnvironments: useLinkedEnvironments(environmentId) },
    m,
  );
  const sender = senders.find(({ id }) => id === sendFrom)!;
  const account = status.data?.account ?? null;
  const target = { environmentId, input: {} };
  const locked = isManagedSettingPath(managedPolicy, "teams.sendFrom");
  const disabled = !canWrite || props.projectScoped || locked;
  const problem =
    account !== null
      ? undefined
      : state.status === "failed"
        ? (errorDisplayMessage(state.error, m) ?? String(state.error))
        : (status.error ?? undefined);
  const row = (
    <ListRowLayout
      icon="bubble.left.and.bubble.right"
      label={gt`Send from`}
      detail={sender.label}
      disabled={disabled}
      accessory={
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      }
    />
  );

  return (
    <SettingsSection
      separated
      title={props.title(m(TEAMS_TITLE))}
      problem={problem}
      footer={[
        m(TEAMS_DESCRIPTION),
        teamsSenderNote(sender, environmentId, m),
        ...(locked && managedPolicy
          ? [gt`Managed by ${{ organization: managedPolicy.organization }}.`]
          : props.projectScoped
            ? [gt`This applies to the whole environment. Select All projects to change it.`]
            : []),
      ].join(" ")}
    >
      {disabled ? (
        row
      ) : (
        <Menu
          actions={senders.map(({ id, label }) => ({
            id: id ?? OFF,
            title: label,
            state: id === sendFrom ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => {
            const next = senders.find(({ id }) => (id ?? OFF) === nativeEvent.event);
            if (next === undefined) return;
            void update({ environmentId, input: { patch: { teams: { sendFrom: next.id } } } });
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`${{ label: gt`Send from` }}, ${{ value: sender.label }}`}
            className="active:opacity-70"
          >
            {row}
          </Pressable>
        </Menu>
      )}
      {account !== null ? (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Sign out`}
          description={`${account.name} · ${account.email}`}
          disabled={!canSignIn}
          onPress={() => void signOut(target)}
        />
      ) : sendFrom !== environmentId ? null : state.status === "waiting" ? (
        <ListActionRow
          icon="safari"
          label={gt`Copy code & open Microsoft`}
          description={gt`Enter ${{ code: state.prompt.userCode }}`}
          onPress={() => {
            void Clipboard.setStringAsync(state.prompt.userCode).catch(() => undefined);
            void tryOpenExternalUrl(state.prompt.verificationUri, "provider-auth");
          }}
        />
      ) : (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Sign in with Microsoft`}
          description={gt`Messages go out under the account you sign in with.`}
          disabled={!canSignIn || status.data === null}
          loading={state.status === "starting"}
          onPress={() =>
            void runTeamsSignIn({ start: () => start(target), wait: () => wait(target), setState })
          }
        />
      )}
      {account === null && state.status === "waiting" ? (
        <ListActionRow
          icon="xmark"
          label={gt`Cancel`}
          onPress={() => {
            setState({ status: "idle" });
            void cancel(target);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
