import { CommandId, MessageId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  TeamsError,
  type TeamsForwardSettings,
  type TeamsForwardStatus,
} from "@t3tools/contracts/teams";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { firstListedModel, isProviderRunnable } from "@t3tools/shared/listedModels";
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
});
const settingsJson = Schema.fromJsonString(Settings);
const encodeSettings = Schema.encodeSync(settingsJson);
const decodeSettings = Schema.decodeUnknownEffect(settingsJson);
const NAME = "teams-forwards";
const CURSOR = "teams-forwards-cursor";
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
        onNone: () => Effect.succeed({ projectId: null, owner: null }),
        onSome: (bytes) => decodeSettings(new TextDecoder().decode(bytes)),
      }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Could not load Teams forwards. Forwarding is off.", cause).pipe(
        Effect.as({ projectId: null, owner: null }),
      ),
    ),
  );
  const config = yield* SubscriptionRef.make<typeof Settings.Type>(initial);

  const targets = Effect.fn("TeamsForwards.targets")(
    function* () {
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
          resolveProjectSettings(saved, id, project).settings.defaultModelSelection ??
          firstListedModel(source, id, null);
        const provider = providers.find((p) => p.instanceId === selected?.instanceId);
        const model =
          provider &&
          isProviderRunnable(source, id, provider) &&
          (provider.supportedRuntimeModes?.includes("approval-required") ?? true)
            ? selected
            : null;
        return { id, project, model };
      });
    },
    Effect.mapError((cause) => refused("Could not load the projects for Teams forwards.", cause)),
  );

  const status = Effect.gen(function* () {
    if (!(yield* alerts.isOn)) return undefined;
    const { owner, projectId } = yield* SubscriptionRef.get(config);
    return {
      enabled: owner !== null,
      projectId,
      projects: (yield* targets()).map(({ id, project, model }) => ({
        id,
        title: project?.title ?? "",
        model: model?.model ?? null,
      })),
    };
  });

  const destination = Effect.fn("TeamsForwards.destination")(
    function* (projectId: ProjectId | null) {
      const target = (yield* targets()).find(({ id }) => id === projectId);
      if (!target?.model)
        return yield* refused(
          "Choose an available project and a model that supports Supervised mode.",
        );
      const { project, model } = target;
      if (project === null) return { model, workspaceStrategy: { type: "root" as const } };
      const remote = yield* git.resolvePrimaryRemoteName(project.workspaceRoot);
      const branch = yield* git.resolveDefaultBranchName(project.workspaceRoot, remote);
      if (!branch)
        return yield* refused("The project needs a remote default branch to start a worktree.");
      return {
        model,
        workspaceStrategy: {
          type: "worktree" as const,
          baseRef: `${remote}/${branch}`,
          startFromOrigin: true,
        },
      };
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
        let owner = null;
        if (input.enabled) {
          const identity = yield* account;
          if (!identity)
            return yield* refused("Turn on alerts on the machine signed in to Teams first.");
          yield* destination(input.projectId);
          const before = previous.owner;
          owner =
            before?.chatId === identity.chatId && before.userId === identity.userId
              ? before
              : { ...identity, since: yield* Clock.currentTimeMillis };
        }
        const next = { projectId: input.projectId, owner };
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
    Effect.flatMap(({ owner, projectId }) =>
      owner === null ? Effect.void : configure({ enabled: false, projectId }),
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

  const poll = Effect.fn("TeamsForwards.poll")(function* (
    owner: typeof OWNER.Type,
    projectId: ProjectId | null,
  ) {
    const identity = yield* account;
    if (identity?.chatId !== owner.chatId || identity.userId !== owner.userId)
      return yield* disable;
    const saved = yield* secrets.get(CURSOR);
    const checkpoint = Option.isSome(saved) ? Number(new TextDecoder().decode(saved.value)) : 0;
    const overlap = Duration.toMillis(OVERLAP);
    const since = DateTime.makeUnsafe(Math.max(owner.since, checkpoint - overlap));
    const started = yield* Clock.currentTimeMillis;
    const messages = yield* teams.forwardMessages(owner.chatId, since);
    for (const message of messages) {
      const forward = readForward(message, owner);
      if (!forward) continue;
      const bytes = new TextEncoder().encode(`${owner.userId}\0${owner.chatId}\0${message.id}`);
      const key = `teams-forward:${Hex.encode(yield* digest.digest(Digest.sha256, bytes))}`;
      const commandId = CommandId.make(key);
      if (yield* threads.hasReceipt(commandId)) continue;
      const { model, workspaceStrategy } = yield* destination(projectId);
      const target = projectId ?? (yield* folders.ensureScratchProject).projectId;
      const active = yield* account;
      if (active?.chatId !== owner.chatId || active.userId !== owner.userId) return;
      if ((yield* SubscriptionRef.get(config)).owner !== owner) return;
      const result = yield* launches.launch({
        commandId,
        projectId: target,
        title: "Teams forward",
        // A saved provider option can select its own permission mode.
        modelSelection: { instanceId: model.instanceId, model: model.model },
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy,
        createdBy: "system",
        creationSource: "server",
        initialMessage: {
          messageId: MessageId.make(key),
          attachments: [],
          text: forwardPrompt(forward, yield* random.uuidV4()),
        },
      });
      if (result.resumed) continue;
      yield* alerts
        .send({
          id: key,
          title: "Thread started",
          message: forward.omitted,
          questions: [],
          threadUrl: hostedThreadLink({ environmentId: here, threadId: result.threadId }, hosted),
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not confirm a Teams forward", {
              threadId: result.threadId,
              cause,
            }),
          ),
        );
    }
    // Advance only after the entire window succeeded. Quiet polls need no disk writes.
    if (messages.length > 0 && started - checkpoint >= overlap) {
      yield* secrets.set(CURSOR, new TextEncoder().encode(String(started)));
    }
  });

  yield* forkParked(
    SubscriptionRef.changes(config).pipe(
      Stream.switchMap(({ owner, projectId }) =>
        owner === null
          ? Stream.empty
          : Stream.fromEffect(
              poll(owner, projectId).pipe(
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
