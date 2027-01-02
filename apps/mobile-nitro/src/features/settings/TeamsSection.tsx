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
  teamsAccountMachines,
  teamsAccountNote,
  teamsAccountTitle,
  teamsAlertsNote,
  teamsAlertsSetting,
  teamsForwardSetting,
  teamsMachineReach,
  teamsScopePatchTargets,
  teamsScopeSenders,
  teamsScopeSummary,
  teamsSenderNote,
  type TeamsScopeEnvironment,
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

import { openModelPickerForDraft } from "../modelPicker/ModelPicker.tsx";
import { buildModelOptions } from "../modelPicker/modelOptions.ts";
import { useMessages } from "../../i18n/messages.ts";
import { copyText, openUrl } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { formatQueryError } from "../../state/forge.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { teamsEnvironment } from "../../state/teams.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { chooseOption, promptSecret } from "../../ui/uikit.ts";
import { ActionRow, SETTINGS_SECTION_GAP, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";
import { TeamsReviewChatsSection } from "./TeamsReviewChatsSection.tsx";

const NO_LINK_NAMES = Atom.make(
  AsyncResult.initial<{ readonly links: ReadonlyArray<PeerLinkName> }>(),
);
const quiet = { reportFailure: false, reportDefect: false } as const;

function useLinkedEnvironments(
  target: SettingsTarget | undefined,
): ReadonlyMap<EnvironmentId, string> {
  const names = useAtomValue(
    target !== undefined && offersLinkedEnvironments(target.serverConfig)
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

/** Microsoft Teams settings for the environments selected in the top bar. */
export function TeamsSection(props: {
  readonly targets: ReadonlyArray<SettingsTarget>;
  /** Teams is environment-wide, like the other settings a project can't change. */
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedEnvironments = new Map(
    Array.from(presentations, ([id, { entry }]) => [id, entry.target.label]),
  );
  const environments: ReadonlyArray<TeamsScopeEnvironment> = props.targets.map((target) => ({
    environmentId: target.environmentId,
    label: target.label,
    settings: target.serverConfig.settings.teams,
    managedPolicy: target.serverConfig.managedPolicy,
  }));
  const singleTarget = props.targets.length === 1 ? props.targets[0] : undefined;
  const single = environments.length === 1 ? environments[0] : undefined;
  const linkedEnvironments = useLinkedEnvironments(singleTarget);
  const summary = teamsScopeSummary(environments);
  const senders = teamsScopeSenders(
    {
      environments,
      sendFrom: summary.sendFrom,
      sendFromMixed: summary.sendFromMixed,
      linkedEnvironments,
      connectedEnvironments,
    },
    m,
  );
  const sender = summary.sendFromMixed
    ? undefined
    : senders.find(({ id }) => id === summary.sendFrom);
  const sendFromTargets = props.projectScoped
    ? []
    : teamsScopePatchTargets({
        environments,
        path: "teams.sendFrom",
        canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
      });
  const skipReviewTargets = props.projectScoped
    ? []
    : teamsScopePatchTargets({
        environments,
        path: "teams.sendWithoutReview",
        canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
      });
  const sendingEnvironment = environments.find(({ settings }) => settings.sendFrom !== null);
  const lockedPolicy =
    single !== undefined && isManagedSettingPath(single.managedPolicy, "teams.sendFrom")
      ? single.managedPolicy
      : null;

  const chooseSender = () =>
    void chooseOption(
      m(msg("Send from")),
      senders.map(({ id, label }) => ({
        title: label,
        selected: !summary.sendFromMixed && id === summary.sendFrom,
      })),
    ).then((index) => {
      const next = senders[index];
      if (next === undefined) return;
      for (const targetId of sendFromTargets) {
        void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: next.id } } },
        });
      }
    });

  const accountRows = teamsAccountMachines({
    environments,
    sendFrom: summary.sendFrom,
    sendFromMixed: summary.sendFromMixed,
    senderLabel: sender?.label,
  });
  const turnOnEveryInScope = (senderId: EnvironmentId) =>
    Promise.all(
      teamsScopePatchTargets({
        environments,
        path: "teams.sendFrom",
        canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
        alsoInclude: senderId,
      }).map((targetId) =>
        runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: senderId } } },
        }),
      ),
    );
  return (
    <View layout={{ gap: SETTINGS_SECTION_GAP }}>
      <GroupedSection
        separated
        title={m(TEAMS_TITLE)}
        footer={[
          m(TEAMS_DESCRIPTION),
          teamsSenderNote({ sender, sendFromMixed: summary.sendFromMixed, environments }, m),
          ...(lockedPolicy
            ? [m(msg`Managed by ${{ organization: lockedPolicy.organization }}.`)]
            : props.projectScoped
              ? [m(msg("This applies to the whole environment. Select All projects to change it."))]
              : []),
        ].join(" ")}
      >
        <GroupedRow
          icon="bubble.left.and.bubble.right"
          title={m(msg("Send from"))}
          detail={summary.sendFromMixed ? m(msg("Mixed")) : (sender?.label ?? m(msg("Off")))}
          chevron
          disabled={sendFromTargets.length === 0}
          onPress={chooseSender}
        />
        {!summary.anyEnabled ? null : (
          <ToggleRow
            title={m(TEAMS_SKIP_REVIEW_TITLE)}
            description={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
            value={summary.sendWithoutReview}
            disabled={skipReviewTargets.length === 0}
            onChange={(value) => {
              for (const targetId of skipReviewTargets) {
                void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                  environmentId: targetId,
                  input: { patch: { teams: { sendWithoutReview: value } } },
                });
              }
            }}
          />
        )}
      </GroupedSection>
      {sendingEnvironment === undefined || summary.sendWithoutReview ? null : (
        <TeamsReviewChatsSection
          environmentId={sendingEnvironment.environmentId}
          chats={summary.chatsWithoutReview}
          disabled={skipReviewTargets.length === 0}
          onChange={(chatsWithoutReview) => {
            for (const targetId of skipReviewTargets) {
              void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                environmentId: targetId,
                input: { patch: { teams: { chatsWithoutReview } } },
              });
            }
          }}
        />
      )}
      {accountRows.map((entry) => (
        <Fragment key={entry.environmentId}>
          <TeamsAccountSection
            environmentId={entry.environmentId}
            machine={entry.machine}
            chosen={entry.chosen}
            projectScoped={props.projectScoped}
            onTurnOn={() => turnOnEveryInScope(entry.environmentId)}
          />
          <TeamsAlertsSection
            environmentId={entry.environmentId}
            machine={entry.machine}
            chosen={entry.chosen}
            projectScoped={props.projectScoped}
          />
          <TeamsForwardsSection
            environmentId={entry.environmentId}
            chosen={entry.chosen}
            projectScoped={props.projectScoped}
          />
        </Fragment>
      ))}
    </View>
  );
}

/** A machine's Microsoft sign-in, managed over this app's own connection to that machine. */
function TeamsAccountSection(props: {
  readonly environmentId: EnvironmentId;
  /** The machine's name, or null when editing that single machine alone. */
  readonly machine: string | null;
  readonly chosen: boolean;
  readonly projectScoped: boolean;
  readonly onTurnOn: () => Promise<unknown>;
}) {
  const m = useMessages();
  const { environmentId, machine, chosen, onTurnOn } = props;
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
      title={teamsAccountTitle({ machine, chosen }, m)}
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
          onPress={() => void onTurnOn()}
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
              onSignedIn: reach === "off" ? onTurnOn : undefined,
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
  readonly machine: string | null;
  readonly chosen: boolean;
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const { environmentId, machine, chosen } = props;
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
      title={
        machine !== null
          ? m(msg`${{ title: m(TEAMS_ALERTS_TITLE) }} · ${{ label: machine }}`)
          : m(TEAMS_ALERTS_TITLE)
      }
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

function TeamsForwardsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly chosen: boolean;
  readonly projectScoped: boolean;
}) {
  const m = useMessages();
  const { environmentId, chosen } = props;
  const status = useAtomValue(teamsEnvironment.status({ environmentId, input: {} }));
  const canOperate = useAtomValue(teamsEnvironment.setForwards.permissionAtom(environmentId));
  const forwards = teamsForwardSetting(
    AsyncResult.getOrElse(status, () => null),
    chosen,
    useAtomValue(serverEnvironment.configValueAtom(environmentId)),
    m,
  );
  if (!forwards) return null;
  const disabled = !canOperate || props.projectScoped;
  return (
    <GroupedSection separated footer={forwards.details}>
      <ToggleRow
        title={forwards.title}
        description={forwards.description}
        disabled={disabled || !forwards.canToggle}
        value={forwards.enabled}
        onChange={(enabled) =>
          void runAtomCommand(appAtomRegistry, teamsEnvironment.setForwards, {
            environmentId,
            input: forwards.toggle(enabled),
          })
        }
      />
      {forwards.pickers.map(({ label, title, icon, options, pick }) => (
        <GroupedRow
          key={label}
          icon={icon}
          title={label}
          detail={title}
          chevron
          disabled={disabled}
          onPress={() =>
            void chooseOption(label, options).then((index) => {
              const input = pick(options[index]?.key ?? null);
              if (input)
                void runAtomCommand(appAtomRegistry, teamsEnvironment.setForwards, {
                  environmentId,
                  input,
                });
            })
          }
        />
      ))}
      <GroupedRow
        icon="brain"
        title={forwards.modelLabel}
        detail={forwards.modelDetail}
        chevron
        disabled={disabled}
        onPress={() =>
          openModelPickerForDraft({
            environmentId,
            modelOptions: buildModelOptions(
              forwards.config,
              forwards.selection,
              forwards.projectId,
            ),
            projectId: forwards.projectId,
            selection: forwards.selection,
            onSelectModel: (selection) =>
              void runAtomCommand(appAtomRegistry, teamsEnvironment.setForwards, {
                environmentId,
                input: forwards.setModel(selection),
              }),
          })
        }
      />
      {forwards.resetLabel ? (
        <GroupedRow
          title={forwards.resetLabel}
          disabled={disabled}
          onPress={() =>
            void runAtomCommand(appAtomRegistry, teamsEnvironment.setForwards, {
              environmentId,
              input: forwards.setModel(null),
            })
          }
        />
      ) : null}
    </GroupedSection>
  );
}
