import {
  linkOriginIsFenced,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { agentHookCommands, type AgentHooks } from "@t3tools/contracts/t3ProjectFile";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerSettingsService } from "../serverSettings.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import { projectHookContext } from "./ContextHandoffDelivery.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type { ProjectionStoreV2Error } from "./ProjectionStore.ts";

interface TurnHooks {
  readonly context: string;
  readonly afterToolUse?: Effect.Effect<string>;
}

export class ProjectAgentHooks extends Context.Service<
  ProjectAgentHooks,
  {
    readonly prepare: (
      thread: OrchestrationV2AppThread,
      sessionStart: Effect.Effect<boolean, ProjectionStoreV2Error>,
    ) => Effect.Effect<TurnHooks | undefined>;
  }
>()("t3/orchestration-v2/ProjectAgentHooks") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
  const approvals = yield* LayoutCommandApprovals.LayoutCommandApprovals;
  const processes = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const windows = yield* HostProcess.isWindows;
  const settings = yield* ServerSettingsService;
  const blocked = settings.managedPolicy?.limits?.worktreeLayoutCommands === false;

  const read = Effect.fn("ProjectAgentHooks.read")(function* (
    projectId: OrchestrationV2AppThread["projectId"],
  ) {
    const project = yield* projects.get(projectId);
    if (Option.isNone(project)) return;
    const root = project.value.workspaceRoot;
    const config = yield* loader.load(root);
    const hooks = Option.getOrUndefined(config)?.agentHooks;
    if (!hooks) return;
    const command = agentHookCommands(hooks);
    if (!(yield* approvals.isApproved({ projectId, kind: "agentHooks", command }))) return;
    return { root, hooks, command };
  });

  const execute = Effect.fn("ProjectAgentHooks.execute")(
    function* (
      thread: OrchestrationV2AppThread,
      root: string,
      hooks: AgentHooks,
      event: keyof AgentHooks,
    ) {
      const argv = hooks[event];
      if (!argv) return "";
      const [executable, ...args] = argv;
      const command = expandHomePath(executable, home);
      if (!path.isAbsolute(command) || (windows && !/^[a-z]:[\\/].*\.exe$/iu.test(command))) {
        yield* Effect.logWarning("Agent hook needs an absolute executable path", { event, root });
        return "";
      }
      const result = yield* processes.run({
        command,
        args,
        cwd: home,
        stdin: "",
        timeout: "5 seconds",
        maxOutputBytes: 8192,
        env: {
          T3CODE_THREAD_ID: thread.id,
          T3CODE_PROJECT_ROOT: root,
          T3CODE_WORKTREE_PATH: thread.worktreePath ?? root,
          T3CODE_HOOK_EVENT: event,
        },
      });
      if (result.code !== 0 || result.stdoutInvalidUtf8) {
        yield* Effect.logWarning("Agent hook failed", {
          event,
          root,
          code: result.code,
          invalidUtf8: result.stdoutInvalidUtf8,
        });
        return "";
      }
      const text = result.stdout.trim();
      if (!text) return "";
      return projectHookContext(event, text);
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not run project agent hook", error).pipe(Effect.as("")),
    ),
  );

  const prepare = Effect.fn("ProjectAgentHooks.prepare")(
    function* (
      thread: OrchestrationV2AppThread,
      sessionStart: Effect.Effect<boolean, ProjectionStoreV2Error>,
    ) {
      if (blocked || (thread.linkOrigin && linkOriginIsFenced(thread.linkOrigin))) return;
      const approved = yield* read(thread.projectId);
      if (!approved) return;
      const { root, hooks } = approved;
      const context =
        hooks.sessionStart || hooks.beforePrompt
          ? yield* execute(
              thread,
              root,
              hooks,
              (yield* sessionStart) ? "sessionStart" : "beforePrompt",
            )
          : "";
      if (!hooks.afterToolUse) return { context };
      // An active turn may outlive an edit or revocation. Never switch commands mid-turn.
      const afterToolUse = read(thread.projectId).pipe(
        Effect.flatMap((current) =>
          current?.command === approved.command && current.root === root
            ? execute(thread, root, hooks, "afterToolUse")
            : Effect.succeed(""),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not recheck project hooks", error).pipe(Effect.as("")),
        ),
      );
      return { context, afterToolUse };
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not prepare project hooks", error).pipe(Effect.as(undefined)),
    ),
  );

  return ProjectAgentHooks.of({ prepare });
});

export const layer = Layer.effect(ProjectAgentHooks, make).pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      T3ProjectFileLoader.layer,
      LayoutCommandApprovals.layer,
      ProcessRunner.layer,
    ),
  ),
);
