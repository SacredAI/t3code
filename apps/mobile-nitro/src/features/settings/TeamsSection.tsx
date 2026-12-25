import { useAtomValue } from "@effect/atom-react";
import {
  linkedEnvironmentNames,
  offersLinkedEnvironments,
} from "@t3tools/client-runtime/link-request";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  runTeamsSignIn,
  TEAMS_ALERTS_TITLE,
  TEAMS_ALERTS_WEBHOOK_LABEL,
  TEAMS_DESCRIPTION,
  TEAMS_SKIP_REVIEW_DESCRIPTION,
  TEAMS_SKIP_REVIEW_TITLE,
  TEAMS_TITLE,
  teamsAccountAction,
  teamsAccountNote,
  teamsAccountTitle,
  teamsAlertsNote,
  teamsAlertsSetting,
  teamsMachineReach,
  teamsPatchTargets,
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
import { View } from "nitro-ui-renderer";
import { Fragment, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText, openUrl } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { formatQueryError } from "../../state/forge.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { teamsEnvironment } from "../../state/teams.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { chooseOption, promptSecret } from "../../ui/uikit.ts";
import { ActionRow, SETTINGS_SECTION_GAP, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

const NO_LINK_NAMES = Atom.make(
  AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>(),
);
const quiet = { reportFailure: false, reportDefect: false } as const;

function connectedTeamsTargets(
  environmentId: EnvironmentId,
  path: "teams.sendFrom" | "teams.sendWithoutReview",
) {
  return teamsPatchTargets({
    environmentId,
    path,
    presentations: appAtomRegistry.get(environmentPresentations.presentationsAtom),
    canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
  });
}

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
  const { sendFrom, sendWithoutReview } = settings.teams;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedEnvironments = new Map(
    Array.from(presentations, ([id, { entry }]) => [id, entry.target.label]),
  );
  const senders = teamsSenders(
    {
      environmentId,
      sendFrom,
      linkedEnvironments: useLinkedEnvironments(props.target),
      connectedEnvironments,
    },
    m,
  );
  const sender = senders.find(({ id }) => id === sendFrom)!;
  const locked = isManagedSettingPath(managedPolicy, "teams.sendFrom");

  const chooseSender = () =>
    void chooseOption(
      m(msg("Send from")),
      senders.map(({ id, label }) => ({ title: label, selected: id === sendFrom })),
    ).then((index) => {
      const next = senders[index];
      if (next === undefined) return;
      for (const targetId of connectedTeamsTargets(environmentId, "teams.sendFrom")) {
        void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: next.id } } },
        });
      }
    });

  const account = { title: props.title, projectScoped: props.projectScoped };
  return (
    <View layout={{ gap: SETTINGS_SECTION_GAP }}>
      <GroupedSection
        separated
        title={props.title(m(TEAMS_TITLE))}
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
        {sendFrom === null ? null : (
          <ToggleRow
            title={m(TEAMS_SKIP_REVIEW_TITLE)}
            description={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
            value={sendWithoutReview}
            disabled={
              !canWrite ||
              props.projectScoped ||
              isManagedSettingPath(managedPolicy, "teams.sendWithoutReview")
            }
            onChange={(value) => {
              for (const targetId of connectedTeamsTargets(
                environmentId,
                "teams.sendWithoutReview",
              )) {
                void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                  environmentId: targetId,
                  input: { patch: { teams: { sendWithoutReview: value } } },
                });
              }
            }}
          />
        )}
      </GroupedSection>
      {sendFrom !== null && sendFrom !== environmentId ? (
        <Fragment key={sendFrom}>
          <TeamsAccountSection
            {...account}
            environmentId={sendFrom}
            machine={sender.label}
            chosen
          />
          <TeamsAlertsSection {...account} environmentId={sendFrom} chosen />
        </Fragment>
      ) : null}
      <TeamsAccountSection
        {...account}
        environmentId={environmentId}
        machine={null}
        chosen={sendFrom === environmentId}
      />
      <TeamsAlertsSection
        {...account}
        environmentId={environmentId}
        chosen={sendFrom === environmentId}
      />
    </View>
  );
}

/** A machine's Microsoft sign-in, managed over this app's own connection to that machine. */
function TeamsAccountSection(props: {
  readonly environmentId: EnvironmentId;
  /** The linked machine's name, or null for the one these settings are for. */
  readonly machine: string | null;
  readonly chosen: boolean;
  readonly title: (title: string) => string;
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const { environmentId, machine, chosen } = props;
  const target = { environmentId, input: {} };
  const reach = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => teamsMachineReach(environmentId, presentation),
  );
  const canSignIn =
    useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const status = useAtomValue(teamsEnvironment.status(target));
  const statusData = AsyncResult.getOrElse(status, () => null);
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const account = statusData?.account ?? null;
  const action = teamsAccountAction({ account, chosen, reach, state });
  // A machine that no longer sends still shows a sign-in it holds, so it can be removed.
  if (action === null || (machine !== null && reach === "unreachable")) return null;

  const turnOn = () =>
    Promise.all(
      connectedTeamsTargets(environmentId, "teams.sendFrom").map((targetId) =>
        runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: environmentId } } },
        }),
      ),
    );
  const problem =
    account !== null
      ? undefined
      : state.status === "failed"
        ? (errorDisplayMessage(state.error, m) ?? String(state.error))
        : status._tag === "Failure"
          ? formatQueryError(status.cause)
          : undefined;
  const signedInAs = account === null ? "" : `${account.name} · ${account.email}`;
  return (
    <GroupedSection
      separated
      title={props.title(teamsAccountTitle({ machine, chosen }, m))}
      problem={problem}
      {...(account === null ? { footer: teamsAccountNote(machine, m) } : {})}
    >
      {action === "sign-out" ? (
        <GroupedRow
          icon="person.crop.circle"
          title={m(msg("Sign out"))}
          subtitle={signedInAs}
          disabled={!canSignIn}
          onPress={() => void runAtomCommand(appAtomRegistry, teamsEnvironment.signOut, target)}
        />
      ) : action === "turn-on" ? (
        <GroupedRow
          icon="person.crop.circle"
          title={m(msg("Turn on sending"))}
          subtitle={signedInAs}
          disabled={!canSignIn}
          onPress={() => void turnOn()}
        />
      ) : action === "cancel" && state.status === "waiting" ? (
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
          disabled={!canSignIn || statusData === null || state.status === "starting"}
          onPress={() =>
            void runTeamsSignIn({
              start: () =>
                runAtomCommand(appAtomRegistry, teamsEnvironment.startSignIn, target, quiet),
              wait: () =>
                runAtomCommand(appAtomRegistry, teamsEnvironment.waitForSignIn, target, quiet),
              onSignedIn: reach === "off" ? turnOn : undefined,
              setState,
            })
          }
        />
      )}
      {action === "cancel" ? (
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

/** Whether a machine tells the user in Teams about agents that wait on them, and its webhook. */
function TeamsAlertsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly chosen: boolean;
  readonly title: (title: string) => string;
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const { environmentId, chosen } = props;
  const status = useAtomValue(teamsEnvironment.status({ environmentId, input: {} }));
  const canChange =
    useAtomValue(teamsEnvironment.turnOnAlerts.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const [turningOn, setTurningOn] = useState(false);
  const [problem, setProblem] = useState<string>();
  const statusData = AsyncResult.getOrElse(status, () => null);
  const alerts = teamsAlertsSetting(statusData, chosen);
  if (alerts === undefined) return null;
  const hasDefaultWebhook = statusData?.defaultAlertsWebhook === true;

  const submit = async (webhookUrl?: string) => {
    setTurningOn(true);
    setProblem(undefined);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamsEnvironment.turnOnAlerts,
      { environmentId, input: webhookUrl ? { webhookUrl } : {} },
      quiet,
    );
    setTurningOn(false);
    if (result._tag === "Success") return;
    const error = squashAtomCommandFailure(result);
    setProblem(errorDisplayMessage(error, m) ?? String(error));
  };
  const turnOn = async () => {
    const entered = await promptSecret({
      title: m(TEAMS_ALERTS_TITLE),
      placeholder: m(TEAMS_ALERTS_WEBHOOK_LABEL),
      confirmText: m(msg("Turn on")),
    });
    const webhookUrl = entered?.trim();
    if (!webhookUrl) return;
    await submit(webhookUrl);
  };
  return (
    <GroupedSection
      separated
      title={props.title(m(TEAMS_ALERTS_TITLE))}
      problem={!alerts ? problem : undefined}
      footer={teamsAlertsNote({ alerts, chosen, hasDefaultWebhook }, m)}
    >
      {hasDefaultWebhook ? (
        <ToggleRow
          title={turningOn ? m(msg("Sending a test…")) : m(TEAMS_ALERTS_TITLE)}
          value={alerts}
          disabled={!canChange || turningOn}
          onChange={(value) => {
            if (value) {
              void submit();
            } else {
              setProblem(undefined);
              void runAtomCommand(appAtomRegistry, teamsEnvironment.turnOffAlerts, {
                environmentId,
                input: {},
              });
            }
          }}
        />
      ) : !alerts ? (
        <ActionRow
          icon="bell.badge"
          title={m(msg("Turn on"))}
          busyTitle={m(msg("Sending a test…"))}
          busy={turningOn}
          spinner
          disabled={!canChange}
          onPress={() => void turnOn()}
        />
      ) : (
        <ActionRow
          icon="xmark"
          title={m(msg("Turn off"))}
          disabled={!canChange}
          onPress={() =>
            void runAtomCommand(appAtomRegistry, teamsEnvironment.turnOffAlerts, {
              environmentId,
              input: {},
            })
          }
        />
      )}
    </GroupedSection>
  );
}
