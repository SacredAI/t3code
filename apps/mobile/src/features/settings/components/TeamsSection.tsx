import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Menu } from "../../../components/ui/Menu";
import { buildModelOptions, groupByProvider } from "../../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../../threads/ThreadSettingsSheet";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useLinkedEnvironments } from "../../../state/peerLinks";
import { environmentPresentations } from "../../../state/presentation";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope } from "../../../state/session";
import { teamsEnvironment } from "../../../state/teams";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";
import { TeamsReviewChatsSection } from "./TeamsReviewChatsSection";

const OFF = "off";

/** Microsoft Teams settings for the environments selected in the top bar. */
export function TeamsSection(props: {
  readonly targets: ReadonlyArray<SettingsTarget>;
  /** Teams is environment-wide, like the other settings a project can't change. */
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const update = useAtomCommand(serverEnvironment.updateSettings);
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
  const single = environments.length === 1 ? environments[0] : undefined;
  const linkedEnvironments = useLinkedEnvironments(single?.environmentId ?? null);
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
  const disabled = sendFromTargets.length === 0;
  const detail = summary.sendFromMixed ? gt`Mixed` : (sender?.label ?? gt`Off`);
  const row = (
    <ListRowLayout
      icon="bubble.left.and.bubble.right"
      label={gt`Send from`}
      detail={detail}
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
        update({
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: senderId } } },
        }),
      ),
    );
  return (
    <>
      <SettingsSection
        separated
        title={m(TEAMS_TITLE)}
        footer={[
          m(TEAMS_DESCRIPTION),
          teamsSenderNote({ sender, sendFromMixed: summary.sendFromMixed, environments }, m),
          ...(lockedPolicy
            ? [gt`Managed by ${{ organization: lockedPolicy.organization }}.`]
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
              state: !summary.sendFromMixed && id === summary.sendFrom ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => {
              const next = senders.find(({ id }) => (id ?? OFF) === nativeEvent.event);
              if (next === undefined) return;
              for (const targetId of sendFromTargets) {
                void update({
                  environmentId: targetId,
                  input: { patch: { teams: { sendFrom: next.id } } },
                });
              }
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`${{ label: gt`Send from` }}, ${{ value: detail }}`}
              className="active:opacity-70"
            >
              {row}
            </Pressable>
          </Menu>
        )}
        {!summary.anyEnabled ? null : (
          <SettingsSwitchRow
            icon="arrow.up.circle"
            label={m(TEAMS_SKIP_REVIEW_TITLE)}
            subtitle={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
            disabled={skipReviewTargets.length === 0}
            value={summary.sendWithoutReview}
            onValueChange={(value) => {
              for (const targetId of skipReviewTargets) {
                void update({
                  environmentId: targetId,
                  input: { patch: { teams: { sendWithoutReview: value } } },
                });
              }
            }}
          />
        )}
      </SettingsSection>
      {sendingEnvironment === undefined || summary.sendWithoutReview ? null : (
        <TeamsReviewChatsSection
          environmentId={sendingEnvironment.environmentId}
          chats={summary.chatsWithoutReview}
          disabled={skipReviewTargets.length === 0}
          onChange={(chatsWithoutReview) => {
            for (const targetId of skipReviewTargets) {
              void update({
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
    </>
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
  const gt = useGT();
  const m = useMessages();
  const { environmentId, machine, chosen, onTurnOn } = props;
  const reach = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => teamsMachineReach(environmentId, presentation),
  );
  const canSignIn =
    useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const start = useAtomCommand(teamsEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(teamsEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(teamsEnvironment.cancelSignIn, { reportFailure: false });
  const signOut = useAtomCommand(teamsEnvironment.signOut);
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const account = status.data?.account ?? null;
  const action = teamsAccountAction({ account, chosen, reach, state });
  // A machine that no longer sends still shows a sign-in it holds, so it can be removed.
  if (action === null || (machine !== null && reach === "unreachable")) return null;

  const target = { environmentId, input: {} };
  const problem =
    account !== null
      ? undefined
      : state.status === "failed"
        ? (errorDisplayMessage(state.error, m) ?? String(state.error))
        : (status.error ?? undefined);
  const signedInAs = account === null ? undefined : `${account.name} · ${account.email}`;
  return (
    <SettingsSection
      separated
      title={teamsAccountTitle({ machine, chosen }, m)}
      problem={problem}
      footer={account === null ? teamsAccountNote(machine, m) : undefined}
    >
      {action === "sign-out" ? (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Sign out`}
          description={signedInAs}
          disabled={!canSignIn}
          onPress={() => void signOut(target)}
        />
      ) : action === "turn-on" ? (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Turn on sending`}
          description={signedInAs}
          disabled={!canSignIn}
          onPress={() => void onTurnOn()}
        />
      ) : action === "cancel" && state.status === "waiting" ? (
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
          disabled={!canSignIn || status.data === null}
          loading={state.status === "starting"}
          onPress={() =>
            void runTeamsSignIn({
              start: () => start(target),
              wait: () => wait(target),
              onSignedIn: reach === "off" ? onTurnOn : undefined,
              setState,
            })
          }
        />
      )}
      {action === "cancel" ? (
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

/** Whether a machine tells the user in Teams about agents that wait on them, and its webhook. */
function TeamsAlertsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
  readonly chosen: boolean;
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, machine, chosen } = props;
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canChange =
    useAtomValue(teamsEnvironment.turnOnAlerts.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const turnOn = useAtomCommand(teamsEnvironment.turnOnAlerts, { reportFailure: false });
  const turnOff = useAtomCommand(teamsEnvironment.turnOffAlerts);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [turningOn, setTurningOn] = useState(false);
  const [problem, setProblem] = useState<string>();
  const alerts = teamsAlertsSetting(status.data, chosen);
  if (alerts === undefined) return null;
  const hasDefaultWebhook = status.data?.defaultAlertsWebhook === true;

  const submit = async (url?: string) => {
    const trimmed = url?.trim();
    if (!hasDefaultWebhook && !trimmed) return;
    setTurningOn(true);
    setProblem(undefined);
    const result = await turnOn({
      environmentId,
      input: trimmed ? { webhookUrl: trimmed } : {},
    });
    setTurningOn(false);
    if (result._tag === "Success") return setWebhookUrl("");
    const error = squashAtomCommandFailure(result);
    setProblem(errorDisplayMessage(error, m) ?? String(error));
  };
  return (
    <SettingsSection
      separated
      title={
        machine !== null
          ? gt`${{ title: m(TEAMS_ALERTS_TITLE) }} · ${{ label: machine }}`
          : m(TEAMS_ALERTS_TITLE)
      }
      problem={!alerts ? problem : undefined}
      footer={teamsAlertsNote({ alerts, chosen, hasDefaultWebhook }, m)}
    >
      {hasDefaultWebhook ? (
        <SettingsSwitchRow
          icon="bell.badge"
          label={turningOn ? gt`Sending a test…` : m(TEAMS_ALERTS_TITLE)}
          disabled={!canChange || turningOn}
          value={alerts}
          onValueChange={(value) => {
            if (value) {
              void submit();
            } else {
              setProblem(undefined);
              void turnOff({ environmentId, input: {} });
            }
          }}
        />
      ) : !alerts ? (
        <>
          <ListInputRow
            secret
            keyboard="url"
            accessibilityLabel={m(TEAMS_ALERTS_WEBHOOK_LABEL)}
            placeholder={m(TEAMS_ALERTS_WEBHOOK_LABEL)}
            value={webhookUrl}
            onChangeText={setWebhookUrl}
            disabled={!canChange || turningOn}
            saving={turningOn}
            returnKeyType="done"
            onSubmit={(url) => void submit(url)}
          />
          <ListActionRow
            icon="bell.badge"
            label={turningOn ? gt`Sending a test…` : gt`Turn on`}
            disabled={!canChange || webhookUrl.trim() === ""}
            loading={turningOn}
            onPress={() => void submit(webhookUrl)}
          />
        </>
      ) : (
        <ListActionRow
          icon="xmark"
          label={gt`Turn off`}
          disabled={!canChange}
          onPress={() => void turnOff({ environmentId, input: {} })}
        />
      )}
    </SettingsSection>
  );
}

function useTeamsForwards(environmentId: EnvironmentId, chosen: boolean) {
  const m = useMessages();
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canOperate = useAtomValue(teamsEnvironment.setForwards.permissionAtom(environmentId));
  const save = useAtomCommand(teamsEnvironment.setForwards);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const forwards = teamsForwardSetting(status.data, chosen, config, m);
  return { forwards, canOperate, save };
}

export function TeamsForwardModelScreen({
  route,
}: StaticScreenProps<{ environmentId: EnvironmentId }>) {
  const navigation = useNavigation();
  const { environmentId } = route.params;
  const { forwards, canOperate, save } = useTeamsForwards(environmentId, true);
  if (!forwards || !canOperate) return null;
  const { config, selection, projectId, setModel } = forwards;
  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={projectId}
      cwd={null}
      providerGroups={groupByProvider(buildModelOptions(config, selection, undefined, projectId))}
      selectedModel={selection}
      prompt=""
      onClose={() => navigation.goBack()}
      onSelectModel={(option) => void save({ environmentId, input: setModel(option.selection) })}
      onUpdateOptionSelections={(options) => {
        if (selection) void save({ environmentId, input: setModel({ ...selection, options }) });
      }}
    />
  );
}

function TeamsForwardsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly chosen: boolean;
  readonly projectScoped: boolean;
}) {
  const navigation = useNavigation();
  const { environmentId, chosen } = props;
  const { forwards, canOperate, save } = useTeamsForwards(environmentId, chosen);
  if (!forwards) return null;
  const disabled = !canOperate || props.projectScoped;
  return (
    <SettingsSection separated footer={forwards.details}>
      <SettingsSwitchRow
        icon="bubble.left.and.bubble.right"
        label={forwards.title}
        subtitle={forwards.description}
        disabled={disabled || !forwards.canToggle}
        value={forwards.enabled}
        onValueChange={(enabled) => void save({ environmentId, input: forwards.toggle(enabled) })}
      />
      {forwards.pickers.map(({ label, title, icon, options, pick }) => {
        const row = (
          <ListRowLayout
            key={label}
            icon={icon}
            label={label}
            detail={title}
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
        return disabled ? (
          row
        ) : (
          <Menu
            key={label}
            actions={options.map(({ key, title, selected }) => ({
              id: key,
              title,
              state: selected ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => {
              const input = pick(nativeEvent.event);
              if (input) void save({ environmentId, input });
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              className="active:opacity-70"
            >
              {row}
            </Pressable>
          </Menu>
        );
      })}
      <ListActionRow
        icon="brain"
        label={forwards.modelLabel}
        detail={forwards.modelDetail}
        disabled={disabled}
        onPress={() => navigation.navigate("SettingsTeamsForwardModel", { environmentId })}
      />
      {forwards.resetLabel ? (
        <ListActionRow
          label={forwards.resetLabel}
          disabled={disabled}
          onPress={() => void save({ environmentId, input: forwards.setModel(null) })}
        />
      ) : null}
    </SettingsSection>
  );
}
