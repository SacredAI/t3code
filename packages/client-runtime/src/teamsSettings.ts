import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { TeamsAccount, TeamsSignInPrompt } from "@t3tools/contracts/teams";
import { mSource, msg, type M } from "gt-i18n";

import { type AtomCommandResult, squashAtomCommandFailure } from "./state/runtime.ts";

export const TEAMS_TITLE = msg("Microsoft Teams");
export const TEAMS_DESCRIPTION = msg(
  "Agents can find your chats and send messages you approve. Each message says an AI wrote it.",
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
    : [...senders, { id: input.sendFrom, label: resolve(msg("Another machine")) }];
}

export function teamsSenderNote(
  sender: TeamsSender,
  environmentId: EnvironmentId,
  resolve: M = mSource,
): string {
  if (sender.id === null) return resolve(msg("Agents here can't use Teams."));
  return sender.id === environmentId
    ? resolve(msg("Machines linked to this one with full access can send from it too."))
    : resolve(
        msg`Sign in to Teams on ${{ machine: sender.label }}, and link this machine to it with full access.`,
      );
}

export type TeamsSignInState =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: TeamsSignInPrompt }
  | { readonly status: "failed"; readonly error: unknown };

/** Starts a sign-in and follows it to its end, however long the user takes to approve it. */
export async function runTeamsSignIn(input: {
  readonly start: () => Promise<AtomCommandResult<TeamsSignInPrompt, unknown>>;
  readonly wait: () => Promise<AtomCommandResult<TeamsAccount, unknown>>;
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
  // A cancel or a newer attempt owns the state by now.
  input.setState((current) =>
    current.status !== "waiting" || current.prompt !== prompt
      ? current
      : finished._tag === "Success"
        ? { status: "idle" }
        : { status: "failed", error: squashAtomCommandFailure(finished) },
  );
}
