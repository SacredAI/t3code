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
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import * as Clipboard from "expo-clipboard";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Menu } from "../../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { appAtomRegistry } from "../../../state/atom-registry";
import { useLinkedEnvironments } from "../../../state/peerLinks";
import { environmentPresentations } from "../../../state/presentation";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../../state/session";
import { teamsEnvironment } from "../../../state/teams";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const OFF = "off";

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
  const { sendFrom, sendWithoutReview } = settings.teams;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedEnvironments = new Map(
    Array.from(presentations, ([id, { entry }]) => [id, entry.target.label]),
  );
  const senders = teamsSenders(
    {
      environmentId,
      sendFrom,
      linkedEnvironments: useLinkedEnvironments(environmentId),
      connectedEnvironments,
    },
    m,
  );
  const sender = senders.find(({ id }) => id === sendFrom)!;
  const locked = isManagedSettingPath(managedPolicy, "teams.sendFrom");
  const readOnly = !canWrite || props.projectScoped;
  const disabled = readOnly || locked;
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

  const account = { title: props.title, projectScoped: props.projectScoped };
  return (
    <>
      <SettingsSection
        separated
        title={props.title(m(TEAMS_TITLE))}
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
              for (const targetId of connectedTeamsTargets(environmentId, "teams.sendFrom")) {
                void update({
                  environmentId: targetId,
                  input: { patch: { teams: { sendFrom: next.id } } },
                });
              }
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
        {sendFrom === null ? null : (
          <SettingsSwitchRow
            icon="arrow.up.circle"
            label={m(TEAMS_SKIP_REVIEW_TITLE)}
            subtitle={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
            disabled={readOnly || isManagedSettingPath(managedPolicy, "teams.sendWithoutReview")}
            value={sendWithoutReview}
            onValueChange={(value) => {
              for (const targetId of connectedTeamsTargets(
                environmentId,
                "teams.sendWithoutReview",
              )) {
                void update({
                  environmentId: targetId,
                  input: { patch: { teams: { sendWithoutReview: value } } },
                });
              }
            }}
          />
        )}
      </SettingsSection>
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
    </>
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
  const gt = useGT();
  const m = useMessages();
  const { environmentId, machine, chosen } = props;
  const reach = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => teamsMachineReach(environmentId, presentation),
  );
  const canSignIn =
    useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId)) &&
    !props.projectScoped;
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const update = useAtomCommand(serverEnvironment.updateSettings);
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
  const turnOn = () =>
    Promise.all(
      connectedTeamsTargets(environmentId, "teams.sendFrom").map((targetId) =>
        update({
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
        : (status.error ?? undefined);
  const signedInAs = account === null ? undefined : `${account.name} · ${account.email}`;
  return (
    <SettingsSection
      separated
      title={props.title(teamsAccountTitle({ machine, chosen }, m))}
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
          onPress={() => void turnOn()}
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
              onSignedIn: reach === "off" ? turnOn : undefined,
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
  readonly chosen: boolean;
  readonly title: (title: string) => string;
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, chosen } = props;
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
      title={props.title(m(TEAMS_ALERTS_TITLE))}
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
