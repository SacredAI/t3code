import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  runTeamsSignIn,
  TEAMS_DESCRIPTION,
  TEAMS_SKIP_REVIEW_DESCRIPTION,
  TEAMS_SKIP_REVIEW_TITLE,
  TEAMS_TITLE,
  teamsAccountAction,
  teamsAccountNote,
  teamsAccountTitle,
  teamsMachineReach,
  teamsSenderNote,
  teamsSenders,
  type TeamsSignInState,
} from "@t3tools/client-runtime/teams-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamsSettings as TeamsSettingsValue } from "@t3tools/contracts/teams";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useLinkedEnvironments } from "~/state/peerLinks";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { teamsEnvironment } from "~/state/teams";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { DeviceCodePrompt } from "./DeviceCodePrompt";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const OFF = "off";

/** Which machine an environment's agents send Microsoft Teams messages from, and its sign-in. */
export function TeamsSettings({
  environmentId,
  settings: { sendFrom, sendWithoutReview },
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: TeamsSettingsValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const senders = teamsSenders(
    { environmentId, sendFrom, linkedEnvironments: useLinkedEnvironments(environmentId) },
    m,
  );
  const sender = senders.find(({ id }) => id === sendFrom)!;
  return (
    <SettingsSection id="microsoft-teams" title={m(TEAMS_TITLE)} description={m(TEAMS_DESCRIPTION)}>
      <SettingsRow
        title={gt`Send from`}
        description={teamsSenderNote(sender, environmentId, m)}
        serverScoped
        managedPaths={["teams.sendFrom"]}
        control={
          <Select
            value={sendFrom ?? OFF}
            onValueChange={(value) => {
              const next = senders.find(({ id }) => (id ?? OFF) === value);
              if (next === undefined) return;
              void updateSettings({
                environmentId,
                input: { patch: { teams: { sendFrom: next.id } } },
              });
            }}
          >
            <SelectTrigger aria-label={gt`Send from`} className="min-w-40" size="sm">
              <SelectValue>{sender.label}</SelectValue>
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
      {sendFrom === null ? null : (
        <SettingsRow
          title={m(TEAMS_SKIP_REVIEW_TITLE)}
          description={m(TEAMS_SKIP_REVIEW_DESCRIPTION)}
          serverScoped
          managedPaths={["teams.sendWithoutReview"]}
          control={
            <Switch
              checked={sendWithoutReview}
              onCheckedChange={(checked) =>
                void updateSettings({
                  environmentId,
                  input: { patch: { teams: { sendWithoutReview: checked } } },
                })
              }
              aria-label={m(TEAMS_SKIP_REVIEW_TITLE)}
            />
          }
        />
      )}
      {sendFrom !== null && sendFrom !== environmentId ? (
        <TeamsAccountRow key={sendFrom} environmentId={sendFrom} machine={sender.label} chosen />
      ) : null}
      <TeamsAccountRow
        environmentId={environmentId}
        machine={null}
        chosen={sendFrom === environmentId}
      />
    </SettingsSection>
  );
}

/** A machine's Microsoft sign-in, managed over this app's own connection to that machine. */
function TeamsAccountRow({
  environmentId,
  machine,
  chosen,
}: {
  readonly environmentId: EnvironmentId;
  /** The linked machine's name, or null for the one these settings are for. */
  readonly machine: string | null;
  readonly chosen: boolean;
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const account = status.data?.account ?? null;
  const action = teamsAccountAction({ account, chosen, reach, state });
  // A machine that no longer sends still shows a sign-in it holds, so it can be removed.
  if (action === null || (machine !== null && reach === "unreachable")) return null;

  const target = { environmentId, input: {} };
  const turnOn = () =>
    updateSettings({ environmentId, input: { patch: { teams: { sendFrom: environmentId } } } });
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
          <Button size="sm" disabled={!canSignIn} onClick={() => void turnOn()}>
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
                onSignedIn: reach === "off" ? turnOn : undefined,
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
