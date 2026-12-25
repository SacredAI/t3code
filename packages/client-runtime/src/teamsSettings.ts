import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { TeamsAccount, TeamsSignInPrompt, TeamsStatus } from "@t3tools/contracts/teams";
import { mSource, msg, type M } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { type AtomCommandResult, squashAtomCommandFailure } from "./state/runtime.ts";

export const TEAMS_TITLE = msg("Microsoft Teams");
export const TEAMS_DESCRIPTION = msg(
  "Agents can read your chats and channels, and send messages you approve. Each message says an AI wrote it.",
);

export const TEAMS_SKIP_REVIEW_TITLE = msg("Send without review");
export const TEAMS_SKIP_REVIEW_DESCRIPTION = msg(
  "Tag a chat and tell the agent to just send it, and the message goes straight out. Agents ask you about any other message.",
);

/** Whether an environment's agents can send Teams messages, so its composer offers chats to tag. */
export const tagsTeamsChats = (
  config: Pick<ServerConfig, "environment" | "settings"> | null | undefined,
): boolean =>
  config?.environment.capabilities.teams === true && config.settings.teams.sendFrom !== null;

export interface TeamsSender {
  /** Null turns Teams off. */
  readonly id: EnvironmentId | null;
  readonly label: string;
}

/** What an environment's agents can send from: nothing, itself, or a machine it links to. */
export function teamsSenders(
  input: {
    readonly environmentId: EnvironmentId;
    readonly sendFrom: EnvironmentId | null;
    readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    readonly connectedEnvironments?: ReadonlyMap<EnvironmentId, string>;
  },
  resolve: M = mSource,
): ReadonlyArray<TeamsSender> {
  const senders: ReadonlyArray<TeamsSender> = [
    { id: null, label: resolve(msg("Off")) },
    { id: input.environmentId, label: resolve(msg("This machine")) },
    ...Array.from(input.linkedEnvironments, ([id, label]) => ({ id, label })),
  ];
  // Its link was removed, or the links are still loading.
  return senders.some(({ id }) => id === input.sendFrom)
    ? senders
    : [
        ...senders,
        {
          id: input.sendFrom,
          label:
            (input.sendFrom === null
              ? undefined
              : input.connectedEnvironments?.get(input.sendFrom)) ??
            resolve(msg("Another machine")),
        },
      ];
}

/**
 * Connected environments that receive a Teams setting change: always the edited environment, plus
 * every other connected Teams-capable environment this client can update.
 */
export function teamsPatchTargets(input: {
  readonly environmentId: EnvironmentId;
  readonly path: "teams.sendFrom" | "teams.sendWithoutReview";
  readonly presentations: ReadonlyMap<
    EnvironmentId,
    Pick<EnvironmentPresentation, "connection" | "serverConfig">
  >;
  readonly canWrite: (environmentId: EnvironmentId) => boolean;
}): ReadonlyArray<EnvironmentId> {
  const targets = new Set<EnvironmentId>([input.environmentId]);
  for (const [id, presentation] of input.presentations) {
    if (id === input.environmentId) continue;
    const config = presentation.connection.phase === "connected" ? presentation.serverConfig : null;
    if (config?.environment.capabilities.teams !== true) continue;
    if (!input.canWrite(id)) continue;
    if (isManagedSettingPath(config.managedPolicy, input.path)) continue;
    targets.add(id);
  }
  return [...targets];
}

export function teamsSenderNote(
  sender: TeamsSender,
  environmentId: EnvironmentId,
  resolve: M = mSource,
): string {
  if (sender.id === null) {
    return resolve(msg("Agents on your connected machines can't use Teams."));
  }
  return sender.id === environmentId
    ? resolve(
        msg(
          "Applies to all connected machines. Linked machines with full access can send from this one too.",
        ),
      )
    : resolve(
        msg`Applies to all connected machines. Needs a Teams sign-in on ${{ machine: sender.label }} and a full-access link to it.`,
      );
}

export type TeamsSignInState =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: TeamsSignInPrompt }
  | { readonly status: "failed"; readonly error: unknown };

/**
 * What this app can do about a machine's sending. One that is `off` refuses to send for the
 * machines linked to it, even while it is signed in.
 */
export type TeamsMachineReach = "unreachable" | "off" | "sending";

export function teamsMachineReach(
  environmentId: EnvironmentId,
  presentation: Pick<EnvironmentPresentation, "connection" | "serverConfig"> | null,
): TeamsMachineReach {
  const config = presentation?.connection.phase === "connected" ? presentation.serverConfig : null;
  if (config?.environment.capabilities.teams !== true) return "unreachable";
  return config.settings.teams.sendFrom === environmentId ? "sending" : "off";
}

/** What a machine's account offers. `chosen` is whether these settings send from that machine. */
export function teamsAccountAction(input: {
  readonly account: TeamsAccount | null;
  readonly chosen: boolean;
  readonly reach: TeamsMachineReach;
  readonly state: TeamsSignInState;
}): "sign-in" | "cancel" | "turn-on" | "sign-out" | null {
  const waiting = input.state.status === "waiting";
  if (input.account === null) return !input.chosen ? null : waiting ? "cancel" : "sign-in";
  // A sign-in that just finished turns the machine on by itself.
  return input.chosen && input.reach === "off" && !waiting ? "turn-on" : "sign-out";
}

/** `machine` names a linked machine; null is the one these settings are for. */
export function teamsAccountTitle(
  input: { readonly machine: string | null; readonly chosen: boolean },
  resolve: M = mSource,
): string {
  if (input.machine !== null) {
    return resolve(msg`Microsoft account on ${{ machine: input.machine }}`);
  }
  return resolve(
    input.chosen ? msg("Microsoft account") : msg("Microsoft account on this machine"),
  );
}

export function teamsAccountNote(machine: string | null, resolve: M = mSource): string {
  return machine === null
    ? resolve(msg("Messages go out under the account you sign in with."))
    : resolve(
        msg`Messages go out under the account you sign in with. Agents on ${{ machine }} can send too.`,
      );
}

export const TEAMS_ALERTS_TITLE = msg("Alerts when an agent waits");
export const TEAMS_ALERTS_WEBHOOK_LABEL = msg("Workflow webhook URL");

/**
 * A machine's alerts as its settings show them, or undefined to leave them out. A webhook it still
 * holds always shows, so it can be removed.
 */
export function teamsAlertsSetting(
  status: TeamsStatus | null,
  chosen: boolean,
): boolean | undefined {
  const alerts = status?.alerts;
  return alerts === false && !(chosen && status?.account) ? undefined : alerts;
}

export function teamsAlertsNote(
  input: {
    readonly alerts: boolean;
    readonly chosen: boolean;
    readonly hasDefaultWebhook?: boolean;
  },
  resolve: M = mSource,
): string {
  if (!input.alerts) {
    return resolve(
      input.hasDefaultWebhook
        ? msg(
            "Get one Teams message when an agent is stuck until you act, from every machine that sends through this one.",
          )
        : msg(
            "Get one Teams message when an agent is stuck until you act, from every machine that sends through this one. Paste the URL of your organization's alerts workflow here.",
          ),
    );
  }
  if (!input.chosen) {
    return resolve(msg("This machine no longer sends. Turn alerts off to stop them."));
  }
  return resolve(
    msg(
      "You get one message when an agent is stuck until you act. Answer questions right in the message.",
    ),
  );
}

/** Starts a sign-in and follows it to its end, however long the user takes to approve it. */
export async function runTeamsSignIn(input: {
  readonly start: () => Promise<AtomCommandResult<TeamsSignInPrompt, unknown>>;
  readonly wait: () => Promise<AtomCommandResult<TeamsAccount, unknown>>;
  /** Runs before the sign-in shows as finished. */
  readonly onSignedIn?: (() => Promise<unknown>) | undefined;
  readonly setState: (update: (current: TeamsSignInState) => TeamsSignInState) => void;
}): Promise<void> {
  input.setState(() => ({ status: "starting" }));
  const started = await input.start();
  if (started._tag === "Failure") {
    input.setState(() => ({ status: "failed", error: squashAtomCommandFailure(started) }));
    return;
  }
  const prompt = started.value;
  input.setState(() => ({ status: "waiting", prompt }));
  const finished = await input.wait();
  if (finished._tag === "Success") await input.onSignedIn?.();
  // A cancel or a newer attempt owns the state by now.
  input.setState((current) =>
    current.status !== "waiting" || current.prompt !== prompt
      ? current
      : finished._tag === "Success"
        ? { status: "idle" }
        : { status: "failed", error: squashAtomCommandFailure(finished) },
  );
}
