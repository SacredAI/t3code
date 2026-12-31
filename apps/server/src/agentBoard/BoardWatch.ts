import * as NodeOS from "node:os";

import type { AgentBoardPost } from "@t3tools/contracts/agentBoard";
import {
  CommandId,
  type EnvironmentId,
  PositiveInt,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";

import * as ServerConfig from "../config.ts";
import { upstreamWebSocketConstructor } from "../device/DeviceHubProxy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { isTerminalRunStatus } from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { agentBoardHubUrl } from "./hubUrl.ts";

/** A command already waiting in the thread hears of a post as we do, and must win. */
const LET_THREAD_HEAR = "5 seconds";
/** The hub hangs up after a minute of silence. */
const STAY_CONNECTED = "30 seconds";
const CONNECT_AGAIN = "1 minute";
const ANSWER_WAIT = "15 seconds";

const Arrivals = Schema.Struct({
  posts: Schema.Array(
    Schema.Struct({
      id: PositiveInt,
      agent: Schema.String,
      person: Schema.String,
      /** The hub shows a session's link only to its owner, so it also says whose post this is. */
      opens: Schema.String,
      asks: Schema.Boolean,
      reply_to: Schema.NullOr(PositiveInt),
      subject: Schema.String,
      body: Schema.String,
      reaches: Schema.Array(Schema.Struct({ opens: Schema.String, directly: Schema.Boolean })),
    }),
  ),
  /** A number from a hub before version 20, which would send every change on the board. */
  more: Schema.Boolean,
  upto: Schema.Int,
});
export type Arrivals = typeof Arrivals.Type;

const Progress = Schema.fromJsonString(Schema.Struct({ hub: Schema.String, upto: Schema.Int }));
const decodeProgress = Schema.decodeUnknownEffect(Progress);
const encodeProgress = Schema.encodeSync(Progress);

class BoardWatchError extends Schema.TaggedError<BoardWatchError>()("BoardWatchError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.detail;
  }
}
const failed = (detail: string) =>
  Effect.mapError((cause: unknown) => new BoardWatchError({ detail, cause }));

interface Delivery {
  readonly threadId: ThreadId;
  readonly post: AgentBoardPost;
}

/** Posts written to a thread of this environment. Topic, machine and branch matches wake nobody. */
export const deliveriesFrom = (
  posts: Arrivals["posts"],
  environmentId: EnvironmentId,
): ReadonlyArray<Delivery> =>
  posts.flatMap((post) =>
    post.reaches.flatMap(({ opens, directly }) => {
      const [, threads, environment, thread] = URL.parse(opens)?.pathname.split("/") ?? [];
      if (!directly || threads !== "threads" || environment !== environmentId || !thread) return [];
      const person = post.person.split("@")[0]?.trim() || null;
      return [
        {
          threadId: ThreadId.make(decodeURIComponent(thread)),
          post: {
            id: post.id,
            kind: post.reply_to !== null ? "reply" : post.asks ? "question" : "ping",
            from: {
              agent: post.agent,
              person,
              standing: post.opens !== "" ? "own" : person === null ? "unverified" : "teammate",
            },
            subject: post.subject,
            body: post.body,
          },
        } satisfies Delivery,
      ];
    }),
  );

/**
 * One look at the board. A post for a busy thread is held: the agent may see it before it stops,
 * and then the hub no longer lists it. The position stays before the oldest held post, so the next
 * look, or the next start, finds it again.
 */
export const lookAtBoard = Effect.fn("BoardWatch.look")(function* <E, R>(input: {
  readonly after: number;
  readonly environmentId: EnvironmentId;
  readonly read: (after: number) => Effect.Effect<Arrivals, E, R>;
  readonly isBusy: (threadId: ThreadId) => Effect.Effect<boolean, E, R>;
  readonly deliver: (delivery: Delivery) => Effect.Effect<void, E, R>;
}) {
  const held = new Set<ThreadId>();
  let upto = input.after;
  let firstHeld: number | undefined;
  let more = true;
  while (more) {
    const found = yield* input.read(upto);
    for (const delivery of deliveriesFrom(found.posts, input.environmentId)) {
      // Asked for each post, because the one before may have woken the thread.
      if (yield* input.isBusy(delivery.threadId)) {
        held.add(delivery.threadId);
        firstHeld ??= delivery.post.id;
      } else {
        yield* input.deliver(delivery);
      }
    }
    more = found.more;
    upto = found.upto;
  }
  return { upto: firstHeld === undefined ? upto : firstHeld - 1, held };
});

const watch = Effect.fn("BoardWatch.watch")(function* (hub: URL) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const http = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const progressPath = path.join(stateDir, "agent-board.json");
  const looks = yield* Queue.sliding<void>(1);
  let held: ReadonlySet<ThreadId> = new Set();

  const saved = fs.readFileString(progressPath).pipe(
    Effect.flatMap(decodeProgress),
    Effect.map((progress) => (progress.hub === hub.origin ? progress.upto : undefined)),
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    failed(`could not read ${progressPath}`),
  );
  const save = (upto: number) =>
    writeFileStringAtomically({
      filePath: progressPath,
      contents: encodeProgress({ hub: hub.origin, upto }),
    }).pipe(failed(`could not write ${progressPath}`));

  const isBusy = (threadId: ThreadId) =>
    projections.findThread(threadId).pipe(
      Effect.flatMap((thread) =>
        thread === null
          ? Effect.succeed(false)
          : projections
              .getThreadRecords(threadId, ["runs"], {
                runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
              })
              .pipe(Effect.map(({ runs }) => runs.length > 0)),
      ),
      failed("could not read the thread a post is for"),
    );
  const deliver = ({ threadId, post }: Delivery) =>
    engine
      .dispatch({
        type: "thread.agent-board-post.deliver",
        // A post seen again while another is held is delivered once.
        commandId: CommandId.make(`server:agent-board:${threadId}:${post.id}`),
        threadId,
        post,
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logInfo("agent board post left on the board", { threadId, post: post.id, error }),
        ),
      );

  const connected = Effect.gen(function* () {
    const keyPath = path.join(NodeOS.homedir(), ".endla", "board", "key");
    const key = (yield* fs
      .readFileString(keyPath)
      .pipe(failed("this account has no agent board key; `board` makes one"))).trim();
    const read = (after: number) =>
      HttpClientRequest.post(new URL("/api/news", hub)).pipe(
        HttpClientRequest.setHeader("x-board-key", key),
        HttpClientRequest.bodyJsonUnsafe({ mine: true, after }),
        http.execute,
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Arrivals)),
        Effect.timeout(ANSWER_WAIT),
        failed("the hub gave no answer T3 Code understands; it needs version 20"),
      );

    // What this hub already holds was shown or missed before T3 Code listened, so it wakes nobody.
    let upto = yield* saved;
    while (upto === undefined) {
      let found = yield* read(0);
      while (found.more) found = yield* read(found.upto);
      upto = found.upto;
      yield* save(upto);
    }

    const address = new URL("/api/general/update-log?mine=true", hub);
    address.protocol = hub.protocol === "https:" ? "wss:" : "ws:";
    const socket = yield* Socket.makeWebSocket(address.href, {
      openTimeout: "10 seconds",
      headers: { "x-board-key": key, origin: hub.origin },
    }).pipe(Effect.provide(upstreamWebSocketConstructor));
    const { pull } = yield* socket.reader;
    const { write } = yield* socket.writer;
    yield* Effect.logInfo("listening to the agent board");

    // The hub also speaks once on connecting, which finds what came while T3 Code was away.
    const listen = Effect.forever(Effect.andThen(pull, Queue.offer(looks, undefined)));
    const stayConnected = Effect.forever(Effect.delay(write("{}"), STAY_CONNECTED));
    const look = Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(looks);
        yield* Effect.sleep(LET_THREAD_HEAR);
        const before = upto ?? 0;
        const seen = yield* lookAtBoard({ after: before, environmentId, read, isBusy, deliver });
        held = seen.held;
        upto = seen.upto;
        if (upto !== before) yield* save(upto);
      }),
    );
    return yield* Effect.raceAllFirst([listen, stayConnected, look]);
  }).pipe(Effect.scoped);

  yield* forkParked(
    Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
      event.type === "run.updated" &&
      isTerminalRunStatus(event.payload.status) &&
      held.has(event.threadId)
        ? Queue.offer(looks, undefined)
        : Effect.void,
    ).pipe(
      Effect.catchCause((cause) => Effect.logWarning("agent board stopped hearing threads", cause)),
    ),
  );

  let lastProblem = "";
  yield* forkParked(
    connected.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        const error = Option.getOrUndefined(Cause.findErrorOption(cause));
        const problem = error?.message ?? Cause.pretty(cause);
        // A laptop away from the tailnet would say this every minute.
        if (problem === lastProblem) return Effect.void;
        lastProblem = problem;
        return Effect.logInfo("not listening to the agent board", { problem, cause });
      }),
      Effect.andThen(Effect.sleep(CONNECT_AGAIN)),
      Effect.forever,
    ),
  );
});

export const layer = Layer.effectDiscard(
  Effect.suspend(() => {
    const hub = agentBoardHubUrl();
    return hub === undefined ? Effect.void : watch(hub);
  }),
);
