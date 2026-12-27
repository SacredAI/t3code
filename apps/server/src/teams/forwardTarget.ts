import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { canRunForwards, forwardEffortDescriptor } from "@t3tools/shared/teamsForwards";
import { findProviderModel } from "@t3tools/shared/listedModels";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { providerOptionDescriptors, withoutAgentModePicks } from "../mcp/delegatedTaskModes.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

export const ForwardEffort = Schema.Struct({ id: Schema.String, value: Schema.String });

// Only a catalogued reasoning choice may cross the supervised launch boundary.
export function forwardModel(provider: ServerProvider, selection: ModelSelection) {
  const { instanceId, model, options } = selection;
  const entry = findProviderModel(provider, model);
  if (!entry) return null;
  const descriptor = forwardEffortDescriptor(entry);
  if (!descriptor) return { instanceId, model };
  const selected = options?.find(({ id }) => id === descriptor.id);
  if (!selected || !withoutAgentModePicks([selected], providerOptionDescriptors(provider))?.length)
    return { instanceId, model };
  const choice = descriptor.options.find(({ id }) => id === selected.value);
  if (!choice) return null;
  return { instanceId, model, effort: { id: descriptor.id, value: choice.id } };
}

export const ForwardQuery = Schema.Struct({
  sender: EnvironmentId,
  repository: Schema.NullOr(Schema.String),
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  model: Schema.String,
  effort: Schema.optionalKey(ForwardEffort),
});
export const ForwardWorkspace = Schema.Union([
  Schema.Struct({ projectId: ProjectId, baseRef: Schema.String }),
  Schema.Null,
]);

const { sampledAt, cpuUtilization, cpuCount, availableMemoryBytes, totalMemoryBytes } =
  HostResourcesSnapshot.fields;
export const ForwardOffer = Schema.Struct({
  target: Schema.NullOr(
    Schema.Struct({
      workspace: ForwardWorkspace,
      instanceId: ProviderInstanceId,
      alwaysOn: Schema.Boolean,
      resources: Schema.Struct({
        sampledAt,
        cpuUtilization,
        cpuCount,
        availableMemoryBytes,
        totalMemoryBytes,
      }),
    }),
  ),
});

export const projectBase = Effect.fn("TeamsForwards.projectBase")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  root: string,
) {
  const remote = yield* git.resolvePrimaryRemoteName(root);
  const branch = yield* git.resolveDefaultBranchName(root, remote);
  return branch ? `${remote}/${branch}` : null;
});

// Probes carry no message text. Only the selected machine gets the forward.
export const offerForward = Effect.fn("TeamsForwards.offer")(function* (
  query: typeof ForwardQuery.Type,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const saved = yield* settings.getSettings;
  if (saved.teams.sendFrom !== query.sender) return { target: null };
  // ThreadAlerts needs a full-access return link to the signed-in machine.
  const link = yield* (yield* PeerLinks.PeerLinks).get(query.sender);
  const now = yield* DateTime.now;
  if (
    !Option.exists(
      link,
      (peer) => peer.access === "full-access" && DateTime.isGreaterThan(peer.expiresAt, now),
    )
  )
    return { target: null };

  let workspace: typeof ForwardWorkspace.Type = null;
  if (query.repository === null) {
    if (Option.isNone(yield* (yield* ManagedProjectFolders.ManagedProjectFolders).scratchRoot))
      return { target: null };
  } else {
    const projects = yield* ProjectService.ProjectService;
    const { projects: all } = yield* projects.listPage({
      cursor: 0,
      limit: Number.MAX_SAFE_INTEGER,
    });
    // Two forks can share an upstream. Match the origin that supplies the worktree.
    const matches = all.filter(
      ({ archivedAt, repositoryIdentity }) =>
        !archivedAt &&
        repositoryIdentity &&
        repositoryGroupingKeyOf(repositoryIdentity) === query.repository,
    );
    const project = matches[0];
    if (matches.length !== 1 || !project) return { target: null };
    const baseRef = yield* projectBase(yield* GitVcsDriver.GitVcsDriver, project.workspaceRoot);
    if (baseRef === null) return { target: null };
    workspace = { projectId: project.id, baseRef };
  }
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const candidates = providers.filter((provider) => {
    if (
      provider.driver !== query.driver ||
      !canRunForwards(
        { settings: saved, managedPolicy: settings.managedPolicy },
        workspace?.projectId ?? null,
        provider,
      )
    )
      return false;
    const model = forwardModel(provider, {
      instanceId: provider.instanceId,
      model: query.model,
      ...(query.effort && { options: [query.effort] }),
    });
    return model !== null && (!query.effort || model.effort !== undefined);
  });
  const provider = candidates.find((p) => p.instanceId === query.instanceId) ?? candidates[0];
  if (!provider) return { target: null };
  const { alwaysOn } = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  const resources = yield* (yield* HostResources.HostResources).read;
  return {
    target: { workspace, instanceId: provider.instanceId, alwaysOn: alwaysOn ?? true, resources },
  };
});
