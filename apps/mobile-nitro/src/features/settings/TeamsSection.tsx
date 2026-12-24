import { useAtomValue } from "@effect/atom-react";
import {
  linkedEnvironmentNames,
  offersLinkedEnvironments,
} from "@t3tools/client-runtime/link-request";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  runTeamsSignIn,
  TEAMS_DESCRIPTION,
  TEAMS_TITLE,
  teamsSenderNote,
  teamsSenders,
  type TeamsSignInState,
} from "@t3tools/client-runtime/teams-settings";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { PeerLinkName } from "@t3tools/contracts/peerLink";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText, openUrl } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { formatQueryError } from "../../state/forge.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { teamsEnvironment } from "../../state/teams.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { chooseOption } from "../../ui/uikit.ts";
import { ActionRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

const NO_LINK_NAMES = Atom.make(
  AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>(),
);
const quiet = { reportFailure: false, reportDefect: false } as const;

function useLinkedEnvironments(target: SettingsTarget): ReadonlyMap<EnvironmentId, string> {
  const names = useAtomValue(
    offersLinkedEnvironments(target.serverConfig)
      ? peerLinkEnvironment.names({ environmentId: target.environmentId, input: {} })
      : NO_LINK_NAMES,
  );
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  return linkedEnvironmentNames({
    links: AsyncResult.getOrElse(names, () => null)?.links ?? [],
    environments: [...presentations].map(([environmentId, { entry }]) => ({
      environmentId,
      label: entry.target.label,
    })),
  });
}

/** Which machine an environment's agents send Microsoft Teams messages from, and its sign-in. */
export function TeamsSection(props: {
  readonly target: SettingsTarget;
  readonly title: (title: string) => string;
  /** Teams is environment-wide, like the other settings a project can't change. */
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const { environmentId } = props.target;
  const { settings, managedPolicy } = props.target.serverConfig;
  const { sendFrom } = settings.teams;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSignIn =
    useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const target = { environmentId, input: {} };
  const status = useAtomValue(teamsEnvironment.status(target));
  const statusData = AsyncResult.getOrElse(status, () => null);
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const senders = teamsSenders(
    { environmentId, sendFrom, linkedEnvironments: useLinkedEnvironments(props.target) },
    m,
  );
  const sender = senders.find(({ id }) => id === sendFrom)!;
  const account = statusData?.account ?? null;
  const locked = isManagedSettingPath(managedPolicy, "teams.sendFrom");
  const problem =
    account !== null
      ? undefined
      : state.status === "failed"
        ? (errorDisplayMessage(state.error, m) ?? String(state.error))
        : status._tag === "Failure"
          ? formatQueryError(status.cause)
          : undefined;

  const chooseSender = () =>
    void chooseOption(
      m(msg("Send from")),
      senders.map(({ id, label }) => ({ title: label, selected: id === sendFrom })),
    ).then((index) => {
      const next = senders[index];
      if (next === undefined) return;
      void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch: { teams: { sendFrom: next.id } } },
      });
    });

  return (
    <GroupedSection
      separated
      title={props.title(m(TEAMS_TITLE))}
      problem={problem}
      footer={[
        m(TEAMS_DESCRIPTION),
        teamsSenderNote(sender, environmentId, m),
        ...(locked && managedPolicy
          ? [m(msg`Managed by ${{ organization: managedPolicy.organization }}.`)]
          : props.projectScoped
            ? [m(msg("This applies to the whole environment. Select All projects to change it."))]
            : []),
      ].join(" ")}
    >
      <GroupedRow
        icon="bubble.left.and.bubble.right"
        title={m(msg("Send from"))}
        detail={sender.label}
        chevron
        disabled={!canWrite || props.projectScoped || locked}
        onPress={chooseSender}
      />
      {account !== null ? (
        <GroupedRow
          icon="person.crop.circle"
          title={m(msg("Sign out"))}
          subtitle={`${account.name} · ${account.email}`}
          disabled={!canSignIn}
          onPress={() => void runAtomCommand(appAtomRegistry, teamsEnvironment.signOut, target)}
        />
      ) : sendFrom !== environmentId ? null : state.status === "waiting" ? (
        <GroupedRow
          icon="safari"
          title={m(msg("Copy code & open Microsoft"))}
          subtitle={m(msg`Enter ${{ code: state.prompt.userCode }}`)}
          onPress={() => {
            copyText(state.prompt.userCode);
            openUrl(state.prompt.verificationUri);
          }}
        />
      ) : (
        <GroupedRow
          icon="person.crop.circle"
          title={
            state.status === "starting" ? m(msg("Starting…")) : m(msg("Sign in with Microsoft"))
          }
          subtitle={m(msg("Messages go out under the account you sign in with."))}
          disabled={!canSignIn || statusData === null || state.status === "starting"}
          onPress={() =>
            void runTeamsSignIn({
              start: () =>
                runAtomCommand(appAtomRegistry, teamsEnvironment.startSignIn, target, quiet),
              wait: () =>
                runAtomCommand(appAtomRegistry, teamsEnvironment.waitForSignIn, target, quiet),
              setState,
            })
          }
        />
      )}
      {account === null && state.status === "waiting" ? (
        <ActionRow
          icon="xmark"
          title={m(msg("Cancel"))}
          onPress={() => {
            setState({ status: "idle" });
            void runAtomCommand(appAtomRegistry, teamsEnvironment.cancelSignIn, target, quiet);
          }}
        />
      ) : null}
    </GroupedSection>
  );
}
