import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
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
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, useState } from "react";

import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "~/hooks/useSettings";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { teamsEnvironment } from "~/state/teams";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { NO_PROVIDER_MODEL_SELECTION, providerInstanceEntriesFor } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { DeviceCodePrompt } from "./DeviceCodePrompt";
import { SecretInput } from "./SecretInput";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { TeamsReviewChatsRow } from "./TeamsReviewChatsRow";

const OFF = "off";
const MIXED = "__mixed__";

/** Settings → Microsoft Teams: follows the top bar scope (All environments or a single machine). */
export function TeamsSettingsPanel() {
  const gt = useGT();
  const { connectedEnvironments } = useSettingsScope();
  const teamsEnvironments: ReadonlyArray<TeamsScopeEnvironment> = connectedEnvironments.flatMap(
    (entry) =>
      entry.serverConfig?.environment.capabilities.teams === true
        ? [
            {
              environmentId: entry.environmentId,
              label: entry.label,
              settings: entry.serverConfig.settings.teams,
              managedPolicy: entry.serverConfig.managedPolicy,
            },
          ]
        : [],
  );
  if (teamsEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {gt`No connected environment in this scope supports Microsoft Teams.`}
        </p>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <TeamsSettings environments={teamsEnvironments} />
    </SettingsPageContainer>
  );
}

/** Which machine the scoped environments send Microsoft Teams messages from, and its sign-in. */
function TeamsSettings({
  environments,
}: {
  readonly environments: ReadonlyArray<TeamsScopeEnvironment>;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedEnvironments = new Map(
    Array.from(presentations, ([id, { entry }]) => [id, entry.target.label]),
  );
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
  const sendFromTargets = teamsScopePatchTargets({
    environments,
    path: "teams.sendFrom",
    canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
  });
  const skipReviewTargets = teamsScopePatchTargets({
    environments,
    path: "teams.sendWithoutReview",
    canWrite: (id) => readEnvironmentScope(id, AuthSettingsWriteScope),
  });
  const sendingEnvironment = environments.find(({ settings }) => settings.sendFrom !== null);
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
        updateSettings({
          environmentId: targetId,
          input: { patch: { teams: { sendFrom: senderId } } },
        }),
      ),
    );
  return (
    <SettingsSection id="microsoft-teams" title={m(TEAMS_TITLE)} description={m(TEAMS_DESCRIPTION)}>
      <SettingsRow
        title={gt`Send from`}
        description={teamsSenderNote(
          { sender, sendFromMixed: summary.sendFromMixed, environments },
          m,
        )}
        serverScoped
        managedPaths={["teams.sendFrom"]}
        control={
          <Select
            value={summary.sendFromMixed ? MIXED : (summary.sendFrom ?? OFF)}
            disabled={sendFromTargets.length === 0}
            onValueChange={(value) => {
              const next = senders.find(({ id }) => (id ?? OFF) === value);
              if (next === undefined) return;
              for (const targetId of sendFromTargets) {
                void updateSettings({
                  environmentId: targetId,
                  input: { patch: { teams: { sendFrom: next.id } } },
                });
              }
            }}
          >
            <SelectTrigger aria-label={gt`Send from`} className="min-w-40" size="sm">
              <SelectValue>
                {summary.sendFromMixed ? gt`Mixed` : (sender?.label ?? gt`Off`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {senders.map(({ id, label }) => (
                <SelectItem key={id ?? OFF} value={id ?? OFF}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {!summary.anyEnabled ? null : (
        <SettingsRow
          title={m(TEAMS_SKIP_REVIEW_TITLE)}
          description={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
          serverScoped
          managedPaths={["teams.sendWithoutReview"]}
          control={
            <Switch
              checked={summary.sendWithoutReview}
              disabled={skipReviewTargets.length === 0}
              onCheckedChange={(checked) => {
                for (const targetId of skipReviewTargets) {
                  void updateSettings({
                    environmentId: targetId,
                    input: { patch: { teams: { sendWithoutReview: checked } } },
                  });
                }
              }}
              aria-label={m(TEAMS_SKIP_REVIEW_TITLE)}
            />
          }
        />
      )}
      {sendingEnvironment === undefined || summary.sendWithoutReview ? null : (
        <TeamsReviewChatsRow
          environmentId={sendingEnvironment.environmentId}
          chats={summary.chatsWithoutReview}
          disabled={skipReviewTargets.length === 0}
          onChange={(chatsWithoutReview) => {
            for (const targetId of skipReviewTargets) {
              void updateSettings({
                environmentId: targetId,
                input: { patch: { teams: { chatsWithoutReview } } },
              });
            }
          }}
        />
      )}
      {accountRows.map((row) => (
        <Fragment key={row.environmentId}>
          <TeamsAccountRow
            environmentId={row.environmentId}
            machine={row.machine}
            chosen={row.chosen}
            onTurnOn={() => turnOnEveryInScope(row.environmentId)}
          />
          <TeamsAlertsRow environmentId={row.environmentId} chosen={row.chosen} />
          <TeamsForwardsRow environmentId={row.environmentId} chosen={row.chosen} />
        </Fragment>
      ))}
    </SettingsSection>
  );
}

/** A machine's Microsoft sign-in, managed over this app's own connection to that machine. */
function TeamsAccountRow({
  environmentId,
  machine,
  chosen,
  onTurnOn,
}: {
  readonly environmentId: EnvironmentId;
  /** The machine's name, or null when editing that single machine alone. */
  readonly machine: string | null;
  readonly chosen: boolean;
  readonly onTurnOn: () => Promise<unknown>;
}) {
  const gt = useGT();
  const m = useMessages();
  const reach = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => teamsMachineReach(environmentId, presentation),
  );
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canSignIn = useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId));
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
    state.status === "failed"
      ? (thrownErrorMessage(state.error, m) ?? String(state.error))
      : status.error;
  return (
    <SettingsRow
      serverScoped
      title={teamsAccountTitle({ machine, chosen }, m)}
      description={
        account !== null
          ? gt`Signed in as ${{ account: `${account.name} · ${account.email}` }}`
          : state.status === "waiting"
            ? gt`Enter this code at Microsoft to finish signing in.`
            : teamsAccountNote(machine, m)
      }
      status={
        problem && account === null ? (
          <span role="alert" className="text-destructive">
            {problem}
          </span>
        ) : undefined
      }
      control={
        action === "sign-out" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!canSignIn}
            onClick={() => void signOut(target)}
          >
            <T>Sign out</T>
          </Button>
        ) : action === "turn-on" ? (
          <Button size="sm" disabled={!canSignIn} onClick={() => void onTurnOn()}>
            <T>Turn on sending</T>
          </Button>
        ) : action === "cancel" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setState({ status: "idle" });
              void cancel(target);
            }}
          >
            <T>Cancel</T>
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!canSignIn || state.status === "starting" || status.data === null}
            onClick={() =>
              void runTeamsSignIn({
                start: () => start(target),
                wait: () => wait(target),
                onSignedIn: reach === "off" ? onTurnOn : undefined,
                setState,
              })
            }
          >
            {state.status === "starting" ? <Spinner /> : null}
            {state.status === "failed" ? gt`Try again` : gt`Sign in`}
          </Button>
        )
      }
    >
      {action === "cancel" && state.status === "waiting" ? (
        <div className="mt-3">
          <DeviceCodePrompt prompt={state.prompt} openLabel={<T>Copy code & open Microsoft</T>} />
        </div>
      ) : null}
    </SettingsRow>
  );
}

/** Whether a machine tells the user in Teams about agents that wait on them, and its webhook. */
function TeamsAlertsRow({
  environmentId,
  chosen,
}: {
  readonly environmentId: EnvironmentId;
  readonly chosen: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canChange = useAtomValue(teamsEnvironment.turnOnAlerts.permissionAtom(environmentId));
  const turnOn = useAtomCommand(teamsEnvironment.turnOnAlerts, { reportFailure: false });
  const turnOff = useAtomCommand(teamsEnvironment.turnOffAlerts);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [turningOn, setTurningOn] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const alerts = teamsAlertsSetting(status.data, chosen);
  if (alerts === undefined) return null;
  const hasDefaultWebhook = status.data?.defaultAlertsWebhook === true;

  const submit = async (url?: string) => {
    setTurningOn(true);
    setProblem(null);
    const trimmed = url?.trim();
    const result = await turnOn({
      environmentId,
      input: trimmed ? { webhookUrl: trimmed } : {},
    });
    setTurningOn(false);
    if (result._tag === "Success") return setWebhookUrl("");
    const error = squashAtomCommandFailure(result);
    setProblem(thrownErrorMessage(error, m) ?? String(error));
  };
  return (
    <SettingsRow
      serverScoped
      title={m(TEAMS_ALERTS_TITLE)}
      description={teamsAlertsNote({ alerts, chosen, hasDefaultWebhook }, m)}
      status={
        problem !== null && !alerts ? (
          <span role="alert" className="text-destructive">
            {problem}
          </span>
        ) : undefined
      }
      control={
        hasDefaultWebhook ? (
          <div className="flex items-center gap-2">
            {turningOn ? <Spinner /> : null}
            <Switch
              checked={alerts}
              disabled={!canChange || turningOn}
              onCheckedChange={(checked) => {
                if (checked) {
                  void submit();
                } else {
                  setProblem(null);
                  void turnOff({ environmentId, input: {} });
                }
              }}
              aria-label={m(TEAMS_ALERTS_TITLE)}
            />
          </div>
        ) : !alerts ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={!canChange}
            onClick={() => void turnOff({ environmentId, input: {} })}
          >
            <T>Turn off</T>
          </Button>
        )
      }
    >
      {!alerts && !hasDefaultWebhook ? (
        <form
          className="mt-3 flex max-w-2xl gap-2 pb-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(webhookUrl);
          }}
        >
          <SecretInput
            aria-label={m(TEAMS_ALERTS_WEBHOOK_LABEL)}
            placeholder={m(TEAMS_ALERTS_WEBHOOK_LABEL)}
            className="min-w-0 flex-1"
            size="sm"
            disabled={!canChange || turningOn}
            value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            disabled={!canChange || turningOn || webhookUrl.trim() === ""}
          >
            {turningOn ? <Spinner /> : null}
            {turningOn ? gt`Sending a test…` : gt`Turn on`}
          </Button>
        </form>
      ) : null}
    </SettingsRow>
  );
}

function TeamsForwardsRow({
  environmentId,
  chosen,
}: {
  readonly environmentId: EnvironmentId;
  readonly chosen: boolean;
}) {
  const m = useMessages();
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canOperate = useAtomValue(teamsEnvironment.setForwards.permissionAtom(environmentId));
  const save = useAtomCommand(teamsEnvironment.setForwards);
  const weights = useClientSettings((settings) => settings.loadBalancingWeights);
  const hydrated = useClientSettingsHydrated();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const forwards = teamsForwardSetting(status.data, chosen, config, m);
  if (!forwards) return null;
  const disabled = !canOperate;
  const { providers } = forwards.config;
  const entries = providerInstanceEntriesFor(providers, settings, forwards.projectId);
  const { instanceId, model } = forwards.selection ?? NO_PROVIDER_MODEL_SELECTION;
  const active = entries.find((entry) => entry.instanceId === instanceId);
  const setModel = (selection: ModelSelection | null) =>
    void save({ environmentId, input: { ...forwards.setModel(selection), weights } });
  return (
    <>
      <SettingsRow
        serverScoped
        title={forwards.title}
        description={forwards.description}
        control={
          <Switch
            checked={forwards.enabled}
            disabled={disabled || !forwards.canToggle || (!forwards.enabled && !hydrated)}
            aria-label={forwards.title}
            onCheckedChange={(enabled) =>
              void save({
                environmentId,
                input: { ...forwards.toggle(enabled), ...(enabled ? { weights } : {}) },
              })
            }
          />
        }
      />
      {forwards.pickers.map(({ label, options, key: selected, title, pick }) => (
        <SettingsRow
          key={label}
          serverScoped
          title={label}
          control={
            <Select
              value={selected}
              disabled={disabled || !hydrated}
              onValueChange={(value) => {
                const input = pick(value);
                if (input) void save({ environmentId, input: { ...input, weights } });
              }}
            >
              <SelectTrigger aria-label={label} className="min-w-40 max-w-64" size="sm">
                <SelectValue>{title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {options.map((item) => (
                  <SelectItem key={item.key} value={item.key}>
                    {item.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ))}
      <SettingsRow
        serverScoped
        title={forwards.modelLabel}
        description={forwards.details}
        resetAction={
          forwards.resetLabel ? (
            <SettingResetButton
              ariaLabel={forwards.resetLabel}
              tooltip={forwards.resetLabel}
              disabled={disabled || !hydrated}
              onClick={() => setModel(null)}
            />
          ) : null
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={instanceId}
              model={model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                instanceId,
                model,
                { keepHiddenSelection: true },
              )}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              {...(!forwards.selection && { triggerLabel: forwards.modelDetail })}
              disabled={disabled || !hydrated}
              isComposerOwned={false}
              onInstanceModelChange={(id, slug) =>
                setModel(pickModelSelection(forwards.selection, id, slug))
              }
            />
            {active && forwards.selection ? (
              <TraitsPicker
                provider={active.driverKind}
                models={active.models}
                model={model}
                modelOptions={forwards.selection.options ?? []}
                allowPromptInjectedEffort={false}
                disabled={disabled || !hydrated}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  setModel(createModelSelection(instanceId, model, options))
                }
              />
            ) : null}
          </div>
        }
      />
    </>
  );
}
