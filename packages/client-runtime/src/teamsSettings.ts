import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { findProviderModel } from "@t3tools/shared/listedModels";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { canRunForwards, forwardEffortDescriptor } from "@t3tools/shared/teamsForwards";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import type {
  TeamsAccount,
  TeamsChat,
  TeamsSettings,
  TeamsSignInPrompt,
  TeamsStatus,
} from "@t3tools/contracts/teams";
import { mSource, msg, type M } from "gt-i18n";

import { TEAMS_CHAT_TYPES } from "./composerThreadItems.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { type AtomCommandResult, squashAtomCommandFailure } from "./state/runtime.ts";

export const TEAMS_TITLE = msg("Microsoft Teams");
export const TEAMS_DESCRIPTION = msg(
  "Agents can read your chats and channels, and send messages as you. Each message says an AI wrote it.",
);

export const TEAMS_SKIP_REVIEW_TITLE = msg("Send to any chat without review");
export const TEAMS_SKIP_REVIEW_DESCRIPTION = msg(
  "In Full access, agents can message any chat without showing you first. In Auto, Claude and Codex check each message for you. In other modes, tag a chat and tell the agent to just send it. You always review edits.",
);

export const TEAMS_REVIEW_CHATS_TITLE = msg("Chats that skip review");
export const TEAMS_REVIEW_CHATS_DESCRIPTION = msg(
  "Agents can message just these chats under the same rules. Add a note, such as “only about code”, and they show you anything that doesn't fit it.",
);

/** A chat that skips review on at least one environment in scope. */
export interface TeamsReviewChat {
  readonly id: string;
  readonly name: string;
  /** Null when the environments have different notes for it. */
  readonly note: string | null;
  /** The environments that have it, or null when all do. */
  readonly onlyOn: ReadonlyArray<string> | null;
}

export const teamsReviewNotePlaceholder = (note: string | null, resolve: M = mSource): string =>
  resolve(note === null ? msg("Different notes. Type one for every machine.") : msg("Any topic"));

/** Where a chat skips review, when that isn't every environment in scope. */
export const teamsReviewChatReach = (
  { onlyOn }: TeamsReviewChat,
  resolve: M = mSource,
): string | null =>
  onlyOn === null ? null : resolve(msg`Only on ${{ machines: onlyOn.join(", ") }}`);

/** Saves a chat on every environment in scope, or null when their notes have to be settled first. */
export const teamsReviewChatForAll = ({
  id,
  name,
  note,
  onlyOn,
}: TeamsReviewChat): TeamsReviewChatChange | null =>
  onlyOn === null || note === null ? null : { [id]: { name, note } };

function teamsReviewChats(
  environments: ReadonlyArray<TeamsScopeEnvironment>,
): ReadonlyArray<TeamsReviewChat> {
  const entries = environments.flatMap(({ label, settings }) =>
    Object.entries(settings.chatsWithoutReview).map(([id, chat]) => ({ id, label, ...chat })),
  );
  return [...Map.groupBy(entries, ({ id }) => id)].map(([id, found]) => {
    const { name, note } = found[0]!;
    return {
      id,
      name,
      note: found.every((entry) => entry.note === note) ? note : null,
      onlyOn: found.length === environments.length ? null : found.map(({ label }) => label),
    };
  });
}

/** The chats a picker can add to those that skip review. */
export const teamsReviewChatChoices = (
  chats: ReadonlyArray<TeamsChat>,
  listed: ReadonlyArray<TeamsReviewChat>,
  resolve: M = mSource,
) =>
  chats
    .filter(({ id }) => !listed.some((chat) => chat.id === id))
    .map(({ id, name, type }) => ({
      id,
      name,
      // A group can carry the same name as the chat with one of its members.
      label: type === "oneOnOne" ? name : `${name} · ${resolve(TEAMS_CHAT_TYPES[type])}`,
    }));

/** What to save when one chat is added, gets a new note, or is removed with null. */
export type TeamsReviewChatChange = NonNullable<
  NonNullable<ServerSettingsPatch["teams"]>["chatsWithoutReview"]
>;

/** Whether an environment's agents can send Teams messages, so its composer offers chats to tag. */
export const tagsTeamsChats = (
  config: Pick<ServerConfig, "environment" | "settings"> | null | undefined,
): boolean =>
  config?.environment.capabilities.teams === true && config.settings.teams.sendFrom !== null;

export interface TeamsScopeEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly settings: TeamsSettings;
  readonly managedPolicy: ServerConfig["managedPolicy"];
}

export interface TeamsSender {
  /** Null turns Teams off. */
  readonly id: EnvironmentId | null;
  readonly label: string;
}

export interface TeamsScopeSummary {
  readonly sendFromMixed: boolean;
  /** The shared sender across every environment in scope, or null when off or mixed. */
  readonly sendFrom: EnvironmentId | null;
  readonly anyEnabled: boolean;
  readonly sendWithoutReview: boolean;
  readonly chatsWithoutReview: ReadonlyArray<TeamsReviewChat>;
}

/** Summarizes the Teams settings of the environments currently selected in the settings top bar. */
export function teamsScopeSummary(
  environments: ReadonlyArray<TeamsScopeEnvironment>,
): TeamsScopeSummary {
  const first = environments[0];
  if (first === undefined) {
    return {
      sendFromMixed: false,
      sendFrom: null,
      anyEnabled: false,
      sendWithoutReview: false,
      chatsWithoutReview: [],
    };
  }
  const sendFromMixed = environments.some(
    (environment) => environment.settings.sendFrom !== first.settings.sendFrom,
  );
  const enabled = environments.filter((environment) => environment.settings.sendFrom !== null);
  return {
    sendFromMixed,
    sendFrom: sendFromMixed ? null : first.settings.sendFrom,
    anyEnabled: enabled.length > 0,
    sendWithoutReview:
      enabled.length > 0 &&
      enabled.every((environment) => environment.settings.sendWithoutReview === true),
    chatsWithoutReview: teamsReviewChats(enabled),
  };
}

/**
 * Candidate senders for the currently scoped environments: Off, every environment in scope, any
 * linked environments, and a fallback entry if the current value isn't in those lists.
 */
export function teamsScopeSenders(
  input: {
    readonly environments: ReadonlyArray<TeamsScopeEnvironment>;
    readonly sendFrom: EnvironmentId | null;
    readonly sendFromMixed: boolean;
    readonly linkedEnvironments?: ReadonlyMap<EnvironmentId, string>;
    readonly connectedEnvironments?: ReadonlyMap<EnvironmentId, string>;
  },
  resolve: M = mSource,
): ReadonlyArray<TeamsSender> {
  const single = input.environments.length === 1 ? input.environments[0] : undefined;
  const seen = new Set<EnvironmentId>();
  const senders: Array<TeamsSender> = [{ id: null, label: resolve(msg("Off")) }];
  const add = (id: EnvironmentId, label: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    senders.push({ id, label });
  };
  if (single !== undefined) {
    add(single.environmentId, resolve(msg("This machine")));
  } else {
    for (const environment of input.environments) {
      add(environment.environmentId, environment.label);
    }
  }
  if (input.linkedEnvironments !== undefined) {
    for (const [id, label] of input.linkedEnvironments) add(id, label);
  }
  if (!input.sendFromMixed && input.sendFrom !== null && !seen.has(input.sendFrom)) {
    add(
      input.sendFrom,
      input.connectedEnvironments?.get(input.sendFrom) ?? resolve(msg("Another machine")),
    );
  }
  return senders;
}

/**
 * Environments in the current top-bar scope that can receive a Teams setting change, optionally
 * also including a chosen sender machine (e.g. when signing in turns sending on for it too).
 */
export function teamsScopePatchTargets(input: {
  readonly environments: ReadonlyArray<TeamsScopeEnvironment>;
  readonly path: "teams.sendFrom" | "teams.sendWithoutReview";
  readonly canWrite: (environmentId: EnvironmentId) => boolean;
  readonly alsoInclude?: EnvironmentId | undefined;
}): ReadonlyArray<EnvironmentId> {
  const targets = new Set<EnvironmentId>();
  for (const environment of input.environments) {
    if (!input.canWrite(environment.environmentId)) continue;
    if (isManagedSettingPath(environment.managedPolicy, input.path)) continue;
    targets.add(environment.environmentId);
  }
  if (input.alsoInclude !== undefined && input.canWrite(input.alsoInclude)) {
    targets.add(input.alsoInclude);
  }
  return [...targets];
}

export function teamsSenderNote(
  input: {
    readonly sender: TeamsSender | undefined;
    readonly sendFromMixed: boolean;
    readonly environments: ReadonlyArray<TeamsScopeEnvironment>;
  },
  resolve: M = mSource,
): string {
  if (input.sendFromMixed) {
    return resolve(
      msg("Different machines send from different accounts. Pick one to apply it to this scope."),
    );
  }
  const single = input.environments.length === 1 ? input.environments[0] : undefined;
  if (input.sender === undefined || input.sender.id === null) {
    return single !== undefined
      ? resolve(msg("Agents here can't use Teams."))
      : resolve(msg("Agents on these machines can't use Teams."));
  }
  if (single !== undefined && input.sender.id === single.environmentId) {
    return resolve(msg("Machines linked to this one with full access can send from it too."));
  }
  return single !== undefined
    ? resolve(
        msg`Needs a Teams sign-in on ${{ machine: input.sender.label }} and a full-access link to it from this machine.`,
      )
    : resolve(
        msg`Needs a Teams sign-in on ${{ machine: input.sender.label }} and a full-access link to it from each other machine.`,
      );
}

/** Machines whose Microsoft account and alerts rows should be rendered for this scope. */
export function teamsAccountMachines(input: {
  readonly environments: ReadonlyArray<TeamsScopeEnvironment>;
  readonly sendFrom: EnvironmentId | null;
  readonly sendFromMixed: boolean;
  readonly senderLabel: string | undefined;
}): ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly machine: string | null;
  readonly chosen: boolean;
}> {
  const single = input.environments.length === 1 ? input.environments[0] : undefined;
  const rows: Array<{
    readonly environmentId: EnvironmentId;
    readonly machine: string | null;
    readonly chosen: boolean;
  }> = [];
  const seen = new Set<EnvironmentId>();
  if (!input.sendFromMixed && input.sendFrom !== null) {
    seen.add(input.sendFrom);
    const isSelf = single !== undefined && single.environmentId === input.sendFrom;
    const inScope = input.environments.find((env) => env.environmentId === input.sendFrom);
    rows.push({
      environmentId: input.sendFrom,
      machine: isSelf ? null : (inScope?.label ?? input.senderLabel ?? null),
      chosen: true,
    });
  }
  for (const environment of input.environments) {
    if (seen.has(environment.environmentId)) continue;
    seen.add(environment.environmentId);
    rows.push({
      environmentId: environment.environmentId,
      machine: single !== undefined ? null : environment.label,
      chosen: false,
    });
  }
  return rows;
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

/** `machine` names a specific machine; null is the single machine these settings are for. */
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

export function teamsForwardSetting(
  status: TeamsStatus | null,
  chosen: boolean,
  config: ServerConfig | null,
  resolve: M = mSource,
) {
  const forwards = status?.forwards;
  if (!forwards || !chosen || !status.account || !status.alerts || !config) return undefined;
  const { enabled, projectId, autoBalance, modelSelection, effectiveModel } = forwards;
  const input = { enabled, projectId, autoBalance, ...(modelSelection && { modelSelection }) };
  const providers = config.providers
    .filter((provider) => canRunForwards(config, projectId, provider))
    .map((provider) => ({
      ...provider,
      models: provider.models.map((model) => {
        const effort = forwardEffortDescriptor(model);
        return { ...model, capabilities: effort ? { optionDescriptors: [effort] } : null };
      }),
    }));
  const active = providers.find((provider) => provider.instanceId === effectiveModel?.instanceId);
  const model = active && effectiveModel && findProviderModel(active, effectiveModel.model);
  const effort = getProviderOptionCurrentLabel(
    model?.capabilities?.optionDescriptors?.[0],
    effectiveModel,
  );
  const details = !effectiveModel
    ? resolve(msg("Choose a project with a model that supports Supervised mode."))
    : modelSelection
      ? resolve(msg("Supervised"))
      : resolve(msg("Project default · Supervised"));
  return {
    projectId,
    config: { ...config, providers },
    selection: effectiveModel,
    modelLabel: resolve(msg("Model for forwards")),
    modelDetail: effectiveModel
      ? [model?.name ?? effectiveModel.model, effort].filter(Boolean).join(" · ")
      : resolve(msg("Choose model")),
    resetLabel: modelSelection && resolve(msg("Use project default")),
    setModel: (selection: ModelSelection | null) => ({
      enabled,
      projectId,
      autoBalance,
      ...(selection && { modelSelection: selection }),
    }),
    title: resolve(msg("Start threads from forwards")),
    description: resolve(
      msg(
        "Forward a message to Workflows. Add a note to give instructions, or the agent will summarize and ask what to do.",
      ),
    ),
    enabled,
    canToggle: enabled || !!effectiveModel,
    toggle: (next: boolean) => ({ ...input, enabled: next }),
    pickers: [
      {
        label: resolve(msg("Project for forwards")),
        icon: "folder" as const,
        options: forwards.projects.map(({ id, title }) => ({
          key: id === null ? "scratch" : `project:${id}`,
          title: id === null ? resolve(msg("No project")) : title,
          selected: id === projectId,
          input: { ...input, projectId: id },
        })),
      },
      {
        label: resolve(msg("Run forwards on")),
        icon: "server.rack" as const,
        options: [false, true].map((auto) => ({
          key: auto ? "auto" : "local",
          title: auto ? resolve(msg("Auto balance")) : resolve(msg("This machine")),
          selected: auto === autoBalance,
          input: { ...input, autoBalance: auto },
        })),
      },
    ].map(({ options, ...picker }) => {
      const selected = options.find((item) => item.selected);
      return {
        ...picker,
        options,
        key: selected?.key ?? "",
        title: selected?.title ?? resolve(msg("Project unavailable")),
        pick: (key: string | null) =>
          options.find((item) => item.key === key && !item.selected)?.input,
      };
    }),
    details,
  };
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
