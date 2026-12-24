import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  runTeamsSignIn,
  TEAMS_DESCRIPTION,
  TEAMS_TITLE,
  teamsSenderNote,
  teamsSenders,
  type TeamsSignInState,
} from "@t3tools/client-runtime/teams-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useLinkedEnvironments } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { teamsEnvironment } from "~/state/teams";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { DeviceCodePrompt } from "./DeviceCodePrompt";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const OFF = "off";

/** Which machine an environment's agents send Microsoft Teams messages from, and its sign-in. */
export function TeamsSettings({
  environmentId,
  sendFrom,
}: {
  readonly environmentId: EnvironmentId;
  readonly sendFrom: EnvironmentId | null;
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
      <TeamsAccountRow environmentId={environmentId} sendsHere={sendFrom === environmentId} />
    </SettingsSection>
  );
}

function TeamsAccountRow({
  environmentId,
  sendsHere,
}: {
  readonly environmentId: EnvironmentId;
  readonly sendsHere: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = useEnvironmentQuery(teamsEnvironment.status({ environmentId, input: {} }));
  const canSignIn = useAtomValue(teamsEnvironment.startSignIn.permissionAtom(environmentId));
  const start = useAtomCommand(teamsEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(teamsEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(teamsEnvironment.cancelSignIn, { reportFailure: false });
  const signOut = useAtomCommand(teamsEnvironment.signOut);
  const [state, setState] = useState<TeamsSignInState>({ status: "idle" });
  const account = status.data?.account ?? null;
  // A machine that no longer sends still shows a sign-in it holds, so it can be removed.
  if (!sendsHere && account === null) return null;

  const target = { environmentId, input: {} };
  const problem =
    state.status === "failed"
      ? (thrownErrorMessage(state.error, m) ?? String(state.error))
      : status.error;
  return (
    <SettingsRow
      serverScoped
      title={<T>Microsoft account</T>}
      description={
        account !== null
          ? gt`Signed in as ${{ account: `${account.name} · ${account.email}` }}`
          : state.status === "waiting"
            ? gt`Enter this code at Microsoft to finish signing in.`
            : gt`Messages go out under the account you sign in with.`
      }
      status={
        problem && account === null ? (
          <span role="alert" className="text-destructive">
            {problem}
          </span>
        ) : undefined
      }
      control={
        account !== null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!canSignIn}
            onClick={() => void signOut(target)}
          >
            <T>Sign out</T>
          </Button>
        ) : state.status === "waiting" ? (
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
      {account === null && state.status === "waiting" ? (
        <div className="mt-3">
          <DeviceCodePrompt prompt={state.prompt} openLabel={<T>Copy code & open Microsoft</T>} />
        </div>
      ) : null}
    </SettingsRow>
  );
}
