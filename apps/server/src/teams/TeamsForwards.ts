import {
  CommandId,
  LoadBalancingWeights,
  MessageId,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  TeamsError,
  type TeamsForwardSettings,
  type TeamsForwardStatus,
} from "@t3tools/contracts/teams";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { canRunForwards } from "@t3tools/shared/teamsForwards";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { firstListedModel } from "@t3tools/shared/listedModels";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { hostedAppUrlConfig } from "../cloud/publicConfig.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { ForwardRoute, makeRouter, routeModel } from "./forwardRouting.ts";
import { forwardModel, projectBase } from "./forwardTarget.ts";
import { forwardPrompt, readForward } from "./forwardMessage.ts";
import * as Teams from "./Teams.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";

const OWNER = Schema.Struct({
  userId: Schema.String,
  chatId: Schema.String,
  since: Schema.Number,
});
const Settings = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  owner: Schema.NullOr(OWNER),
  modelSelection: Schema.optionalKey(ModelSelection),
  autoBalance: Schema.Boolean,
  weights: LoadBalancingWeights,
});
const off = { projectId: null, owner: null, autoBalance: false, weights: {} };
const Progress = Schema.Struct({
  through: Schema.Number,
  notifiedSince: Schema.optional(Schema.Number),
  deliveries: Schema.Record(
    Schema.String,
    Schema.Struct({
      created: Schema.Number,
      // A completed delivery only needs a timestamp until it leaves the overlap.
      route: Schema.NullOr(ForwardRoute),
      failures: Schema.Number,
    }),
  ),
});
const settingsJson = Schema.fromJsonString(Settings);
const encodeSettings = Schema.encodeSync(settingsJson);
const decodeSettings = Schema.decodeUnknownEffect(settingsJson);
const NAME = "teams-forwards";
const PROGRESS = "teams-forwards-progress";
const progressJson = Schema.fromJsonString(Progress);
const encodeProgress = Schema.encodeSync(progressJson);
const decodeProgress = Schema.decodeUnknownEffect(progressJson);
const POLL = Duration.seconds(30);
// Graph may deliver a message after a newer one was already visible.
const OVERLAP = Duration.minutes(5);
const isTeamsError = Schema.is(TeamsError);
const refused = (detail: string, cause?: unknown) =>
  new TeamsError({ reason: "refused", detail, cause });

export class TeamsForwards extends Context.Service<
  TeamsForwards,
  {
    readonly status: Effect.Effect<TeamsForwardStatus | undefined, TeamsError>;
    readonly configure: (input: TeamsForwardSettings) => Effect.Effect<void, TeamsError>;
    readonly disable: Effect.Effect<void, TeamsError>;
  }
>()("t3/teams/TeamsForwards") {}

const make = Effect.gen(function* () {
  const teams = yield* Teams.Teams;
  const alerts = yield* TeamsAlerts.TeamsAlerts;
  const signIn = yield* TeamsSignIn.TeamsSignIn;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const router = yield* makeRouter;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const hosted = yield* hostedAppUrlConfig.pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Teams forwards link to app.t3.codes", { cause }).pipe(
        Effect.as(DEFAULT_HOSTED_APP_URL),
      ),
    ),
  );
  const initial = yield* secrets.get(NAME).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(off),
        onSome: (bytes) => decodeSettings(new TextDecoder().decode(bytes)),
      }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Could not load Teams forwards. Forwarding is off.", cause).pipe(
        Effect.as(off),
      ),
    ),
  );
  const config = yield* SubscriptionRef.make<typeof Settings.Type>(initial);

  const targets = Effect.fn("TeamsForwards.targets")(
    function* (override: ModelSelection | undefined) {
      const [saved, providers, shells, scratch] = yield* Effect.all([
        settings.getSettings,
        registry.getProviders,
        projects.listShells(),
        folders.scratchRoot,
      ]);
      const source = { settings: saved, providers, managedPolicy: settings.managedPolicy };
      const scratchPath = Option.getOrUndefined(scratch);
      const options = [
        ...(scratchPath === undefined ? [] : [null]),
        ...shells.filter((p) => !p.archivedAt && p.workspaceRoot !== scratchPath),
      ];
      return options.map((project) => {
        const id = project?.id ?? null;
        const selected =
          override ??
          resolveProjectSettings(saved, id, project).settings.defaultModelSelection ??
          firstListedModel(source, id, null);
        const provider = providers.find((p) => p.instanceId === selected?.instanceId);
        const model =
          selected && provider && canRunForwards(source, id, provider)
            ? forwardModel(provider, selected)
            : null;
        return { id, project, model, driver: provider?.driver };
      });
    },
    Effect.mapError((cause) => refused("Could not load the projects for Teams forwards.", cause)),
  );

  const status = Effect.gen(function* () {
    if (!(yield* alerts.isOn)) return undefined;
    const { owner, projectId, autoBalance, modelSelection } = yield* SubscriptionRef.get(config);
    const available = yield* targets(modelSelection);
    const current = available.find(({ id }) => id === projectId)?.model;
    return {
      enabled: owner !== null,
      autoBalance,
      projectId,
      ...(modelSelection && { modelSelection }),
      effectiveModel: current ? routeModel(current) : null,
      projects: available.map(({ id, project, model }) => ({
        id,
        title: project?.title ?? "",
        model: model?.model ?? null,
      })),
    };
  });

  const destination = Effect.fn("TeamsForwards.destination")(
    function* ({
      projectId,
      modelSelection,
    }: Pick<typeof Settings.Type, "projectId" | "modelSelection">) {
      const target = (yield* targets(modelSelection)).find(({ id }) => id === projectId);
      if (!target) return yield* refused("Choose an available project under Project for forwards.");
      if (!target.model || !target.driver)
        return yield* refused(
          "Under Model for forwards, choose an available model that supports Supervised mode.",
        );
      const { project, model, driver } = target;
      const root = project?.workspaceRoot;
      const baseRef = project && (yield* projectBase(git, project.workspaceRoot));
      if (project && !baseRef)
        return yield* refused(
          "Choose a project with a remote default branch or select No project.",
        );
      const local: ForwardRoute = {
        environmentId: here,
        label: "This machine",
        linkedAt: null,
        workspace: project && baseRef ? { projectId: project.id, baseRef } : null,
        ...model,
      };
      return { local, root, driver };
    },
    Effect.mapError((cause) =>
      isTeamsError(cause)
        ? cause
        : refused("Could not resolve the project's remote default branch.", cause),
    ),
  );

  const account = Effect.gen(function* () {
    if ((yield* settings.getSettings).teams.sendFrom !== here) return undefined;
    const inbox = yield* alerts.inbox;
    if (!inbox) return undefined;
    const access = yield* signIn.access;
    if (access.account.email !== inbox.recipient) return undefined;
    return { chatId: inbox.chatId, userId: access.userId };
  });

  const configure = Effect.fn("TeamsForwards.configure")(function* (input: TeamsForwardSettings) {
    yield* SubscriptionRef.updateEffect(config, (previous) =>
      Effect.gen(function* () {
        const weights = input.weights ?? previous.weights;
        let owner = previous.owner;
        if ("enabled" in input && input.enabled) {
          const identity = yield* account;
          if (!identity)
            return yield* refused("Turn on alerts on the machine signed in to Teams first.");
          yield* destination(input);
          const before = previous.owner;
          owner =
            before?.chatId === identity.chatId && before.userId === identity.userId
              ? before
              : { ...identity, since: yield* Clock.currentTimeMillis };
        }
        const next =
          "enabled" in input
            ? {
                projectId: input.projectId,
                ...(input.modelSelection && { modelSelection: input.modelSelection }),
                autoBalance: input.autoBalance,
                weights,
                owner: input.enabled ? owner : null,
              }
            : { ...previous, weights };
        yield* secrets.set(NAME, new TextEncoder().encode(encodeSettings(next)));
        return next;
      }),
    ).pipe(
      Effect.mapError((cause) =>
        isTeamsError(cause) ? cause : refused("Could not save Teams forwarding settings.", cause),
      ),
    );
  });

  const disable = SubscriptionRef.get(config).pipe(
    Effect.flatMap(({ owner, ...selection }) =>
      owner === null ? Effect.void : configure({ enabled: false, ...selection }),
    ),
  );

  // A replacement sender has its own receipts. Never catch up on its deliveries if we switch back.
  yield* forkParked(
    Stream.runForEach(yield* settings.subscribeChanges, ({ teams }) =>
      teams.sendFrom === here
        ? Effect.void
        : disable.pipe(
            Effect.catch((cause) => Effect.logWarning("Could not turn off Teams forwards", cause)),
          ),
    ),
  );

  const launch = Effect.fn("TeamsForwards.launch")(function* (
    route: ForwardRoute,
    key: string,
    text: string,
  ) {
    if (route.environmentId !== here) return yield* router.remoteLaunch(route, key, text);
    const { workspace } = route;
    const projectId = workspace?.projectId ?? (yield* folders.ensureScratchProject).projectId;
    return yield* launches.launch({
      commandId: CommandId.make(key),
      projectId,
      title: "Teams forward",
      modelSelection: routeModel(route),
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy: workspace
        ? { type: "worktree", baseRef: workspace.baseRef, startFromOrigin: true }
        : { type: "root" },
      createdBy: "system",
      creationSource: "server",
      initialMessage: { messageId: MessageId.make(key), attachments: [], text },
    });
  });

  const poll = Effect.fn("TeamsForwards.poll")(function* (
    owner: typeof OWNER.Type,
    selection: typeof Settings.Type,
  ) {
    const identity = yield* account;
    if (identity?.chatId !== owner.chatId || identity.userId !== owner.userId)
      return yield* disable;
    const saved = yield* secrets.get(PROGRESS);
    const progress: typeof Progress.Type = Option.isSome(saved)
      ? yield* decodeProgress(new TextDecoder().decode(saved.value))
      : { through: owner.since, deliveries: {} };
    const overlap = Duration.toMillis(OVERLAP);
    const since = Math.max(owner.since, progress.through - overlap);
    const deliveries = { ...progress.deliveries };
    let notifiedSince = progress.notifiedSince;
    const persist = (through = progress.through) =>
      secrets.set(
        PROGRESS,
        new TextEncoder().encode(encodeProgress({ through, deliveries, notifiedSince })),
      );
    const started = yield* Clock.currentTimeMillis;
    const messages = yield* teams.forwardMessages(owner.chatId, DateTime.makeUnsafe(since));
    let through = started;
    const resolveDestination = yield* Effect.cached(destination(selection));
    for (const message of messages) {
      const forward = readForward(message, { ...owner, since });
      if (!forward) continue;
      const bytes = new TextEncoder().encode(`${owner.userId}\0${owner.chatId}\0${message.id}`);
      const key = `teams-forward:${Hex.encode(yield* digest.digest(Digest.sha256, bytes))}`;
      const previous = deliveries[key];
      if (previous?.route === null || (yield* threads.hasReceipt(CommandId.make(key)))) continue;
      const created = DateTime.toEpochMillis(DateTime.makeUnsafe(message.createdDateTime));
      let route = previous?.route;
      if (!route) {
        // A broken destination blocks new choices, not retries with a saved route.
        const resolved = yield* Effect.result(resolveDestination);
        if (Result.isFailure(resolved)) {
          through = Math.min(through, created);
          if (notifiedSince !== owner.since) {
            yield* Effect.logWarning("Teams forwards waiting for a destination", resolved.failure);
            yield* alerts.send({
              id: `${key}:destination`,
              title: "Teams forwards waiting",
              message: `${resolved.failure.detail} Open Settings → Microsoft Teams. T3 will retry automatically.`,
              questions: [],
            });
            notifiedSince = owner.since;
            yield* persist();
          }
          continue;
        }
        notifiedSince = undefined;
        const { local, root, driver } = resolved.success;
        route = selection.autoBalance
          ? yield* router.choose(local, root, driver, selection.weights)
          : local;
        if (!route) {
          deliveries[key] = { created, route: null, failures: 0 };
          yield* persist();
          yield* alerts.send({
            id: key,
            title: "No machine available",
            message:
              "This machine is Manual only and no linked machine qualifies. Choose another setting and forward again.",
            questions: [],
          });
          continue;
        }
        // Commit the choice before any request can leave, including a local launch.
        deliveries[key] = { created, route, failures: 0 };
        yield* persist();
      }
      const active = yield* account;
      if (active?.chatId !== owner.chatId || active.userId !== owner.userId) return;
      if ((yield* SubscriptionRef.get(config)) !== selection) return;
      const result = yield* Effect.result(
        launch(route, key, forwardPrompt(forward, yield* random.uuidV4())),
      );
      if (Result.isFailure(result)) {
        // The reply may have been lost after acceptance. Keep this delivery in the next scan.
        through = Math.min(through, created);
        const failures = (previous?.failures ?? 0) + 1;
        yield* Effect.logWarning("Could not confirm Teams forward launch", {
          environmentId: route.environmentId,
          cause: result.failure,
        });
        if (failures === 2) {
          yield* alerts.send({
            id: `${key}:waiting`,
            title: "Thread start unconfirmed",
            message: `No confirmation from ${route.label}. It may be offline or the thread may already be running. Check there before forwarding again. T3 retries only there. Turn off forwarding to stop retries.`,
            questions: [],
          });
        }
        if (failures <= 2) {
          deliveries[key] = { created, route, failures };
          yield* persist();
        }
        continue;
      }
      deliveries[key] = { created, route: null, failures: 0 };
      yield* persist();
      yield* alerts
        .send({
          id: key,
          title: "Thread started",
          message: [route.linkedAt === null ? "" : route.label, forward.omitted]
            .filter(Boolean)
            .join("\n"),
          questions: [],
          threadUrl: hostedThreadLink(
            { environmentId: route.environmentId, threadId: result.success.threadId },
            hosted,
          ),
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not confirm a Teams forward", {
              threadId: result.success.threadId,
              cause,
            }),
          ),
        );
    }
    if (messages.length && through - progress.through >= overlap) {
      for (const [key, entry] of Object.entries(deliveries)) {
        if (entry.created <= through - overlap) delete deliveries[key];
      }
      yield* persist(through);
    }
  });

  yield* forkParked(
    SubscriptionRef.changes(config).pipe(
      Stream.switchMap((selection) =>
        selection.owner === null
          ? Stream.empty
          : Stream.fromEffect(
              poll(selection.owner, selection).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Could not process Teams forwards", cause),
                ),
                Effect.andThen(Effect.sleep(POLL)),
                Effect.forever,
              ),
            ),
      ),
      Stream.runDrain,
    ),
  );

  return TeamsForwards.of({ status, configure, disable });
});

export const layer = Layer.effect(TeamsForwards, make);
