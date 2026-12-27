import { EnvironmentId, LoadBalancingWeights, ThreadId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { type ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import { chooseLoadBalancedEnvironment } from "@t3tools/shared/load-balancing";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as RepositoryIdentity from "../project/RepositoryIdentityResolver.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { ForwardEffort, ForwardOffer, ForwardWorkspace } from "./forwardTarget.ts";

export const ForwardRoute = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  linkedAt: Schema.NullOr(Schema.Number),
  workspace: ForwardWorkspace,
  instanceId: ProviderInstanceId,
  model: Schema.String,
  effort: Schema.optionalKey(ForwardEffort),
});
export type ForwardRoute = typeof ForwardRoute.Type;

export const routeModel = ({
  instanceId,
  model,
  effort,
}: Pick<ForwardRoute, "instanceId" | "model" | "effort">) =>
  createModelSelection(instanceId, model, effort && [effort]);

const limits = { runtimeMode: "approval-required", interactionMode: "default" } as const;
const launched = Schema.Struct({ threadId: ThreadId });

export const makeRouter = Effect.gen(function* () {
  const env = yield* ServerEnvironment.ServerEnvironment;
  const hosts = yield* HostResources.HostResources;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const repositories = yield* RepositoryIdentity.RepositoryIdentityResolver;

  const choose = Effect.fn("TeamsForwards.choose")(function* (
    local: ForwardRoute,
    root: string | undefined,
    driver: ProviderDriverKind,
    weights: typeof LoadBalancingWeights.Type,
  ) {
    const weight = (id: EnvironmentId) => weights[id] ?? 50;
    // No other host qualifies: use this one, unless the user explicitly excluded it.
    const fallback = weight(local.environmentId) === 0 ? undefined : local;
    if (links.disabled) return fallback;
    const identity = root === undefined ? null : yield* repositories.resolve(root);
    if (root !== undefined && !identity) return fallback;
    const repository = identity && repositoryGroupingKeyOf(identity);
    const candidates = yield* Effect.forEach(
      (yield* links.names).filter(({ environmentId }) => weight(environmentId) > 0),
      ({ environmentId, label }) =>
        Effect.gen(function* () {
          const link = yield* links.get(environmentId);
          if (Option.isNone(link) || link.value.access === "read-only") return undefined;
          const linkedAt = DateTime.toEpochMillis(link.value.linkedAt);
          const { target } = yield* peers.call({
            environmentId,
            expectedLinkedAt: linkedAt,
            limits,
            tool: "teams_forward_target",
            arguments: {
              sender: local.environmentId,
              repository,
              driver,
              instanceId: local.instanceId,
              model: local.model,
              ...(local.effort && { effort: local.effort }),
            },
            success: ForwardOffer,
          });
          if (!target) return undefined;
          return {
            environmentId,
            weight: weight(environmentId),
            alwaysOn: target.alwaysOn,
            resources: target.resources,
            receivedAt: yield* Clock.currentTimeMillis,
            route: {
              ...local,
              environmentId,
              label,
              linkedAt,
              workspace: target.workspace,
              instanceId: target.instanceId,
            },
          };
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.catch((cause) =>
            Effect.logDebug("Skipping unavailable Teams forward target", {
              environmentId,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        ),
      { concurrency: 8 },
    );
    const eligible = candidates.filter((candidate) => candidate !== undefined);
    if (eligible.length === 0) return fallback;
    const { alwaysOn } = yield* env.getDescriptor;
    const selected = chooseLoadBalancedEnvironment(
      [
        {
          environmentId: local.environmentId,
          weight: weight(local.environmentId),
          alwaysOn,
          resources: yield* hosts.read,
        },
        ...eligible,
      ],
      yield* Clock.currentTimeMillis,
    );
    return eligible.find((candidate) => candidate.environmentId === selected)?.route ?? fallback;
  });

  const remoteLaunch = Effect.fn("TeamsForwards.remoteLaunch")(function* (
    route: ForwardRoute,
    key: string,
    message: string,
  ) {
    const { workspace, environmentId, linkedAt } = route;
    if (linkedAt === null) return yield* Effect.die("Missing the link for a remote forward");
    return yield* peers
      .call({
        environmentId,
        expectedLinkedAt: linkedAt,
        limits,
        tool: "t3_thread_launch",
        arguments: {
          clientRequestId: key,
          title: "Teams forward",
          message,
          modelSelection: routeModel(route),
          ...limits,
          ...(workspace === null
            ? { scratch: true }
            : {
                projectId: workspace.projectId,
                workspaceStrategy: {
                  type: "worktree",
                  baseRef: workspace.baseRef,
                  startFromOrigin: true,
                },
              }),
        },
        success: launched,
      })
      .pipe(Effect.timeout("30 seconds"));
  });
  return { choose, remoteLaunch };
});
