import * as NodeOS from "node:os";

import { AgentBoardError } from "@t3tools/contracts/agentBoard";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const ANSWER_WAIT = "15 seconds";

export const boardFailed = (detail: string) =>
  Effect.mapError((cause: unknown) => new AgentBoardError({ detail, cause }));

/** The key by which the hub knows this account. The `board` command makes it. */
export const boardKey = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const key = yield* fs
    .readFileString(path.join(NodeOS.homedir(), ".endla", "board", "key"))
    .pipe(boardFailed("This account has no agent board key. Running `board status` makes one."));
  return key.trim();
});

/** Calls the hub without a session, so it changes nobody's last-seen time. */
export const callBoard = Effect.fn("agentBoard.call")(function* <A, I>(input: {
  readonly hub: URL;
  readonly key: string;
  readonly verb: string;
  readonly ask: Record<string, unknown>;
  readonly answer: Schema.Codec<A, I>;
}) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* HttpClientRequest.post(new URL(`/api/${input.verb}`, input.hub)).pipe(
    HttpClientRequest.setHeader("x-board-key", input.key),
    HttpClientRequest.bodyJsonUnsafe(input.ask),
    http.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.timeout(ANSWER_WAIT),
    boardFailed("Could not reach the agent board's hub."),
  );
  return yield* HttpClientResponse.schemaBodyJson(input.answer)(response).pipe(
    boardFailed("The agent board's hub gave an answer T3 Code does not understand."),
  );
});

/** The thread behind a session's link. The hub shows a link only to the session's owner. */
export const threadBehind = (opens: string) => {
  const [, threads, environment, thread] = URL.parse(opens)?.pathname.split("/") ?? [];
  return threads === "threads" && environment && thread
    ? {
        environmentId: EnvironmentId.make(environment),
        threadId: ThreadId.make(decodeURIComponent(thread)),
      }
    : null;
};
