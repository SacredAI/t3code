import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Teams from "./Teams.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";

const here = EnvironmentId.make("environment:here");
const threadId = ThreadId.make("thread:waiting");
const WEBHOOK = "https://example.environment.api.powerplatform.com/hook";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const question = {
  id: "curve",
  header: "Curve",
  question: "Which pump curve?",
  options: [
    { label: "2023", description: "Older", value: "curve-2023" },
    { label: "2024", description: "Newer", value: "curve-2024" },
  ],
};
const items = {
  user_input: { type: "user_input_request", questions: [question] },
  command: { type: "approval_request", requestKind: "command", prompt: "deploy --token abc123" },
};

interface WorkflowCard {
  readonly body: ReadonlyArray<{ readonly id?: string; readonly text?: string }>;
  readonly actions?: ReadonlyArray<{
    readonly type: string;
    readonly data?: { readonly alertId?: string };
  }>;
}

interface WorkflowRequest {
  readonly recipient: string;
  readonly card: WorkflowCard;
  readonly answered: string;
  readonly receipt: Record<string, unknown>;
}

const makeHarness = Effect.fnUntraced(function* (kind: keyof typeof items | "secret") {
  const sent = yield* Queue.unbounded<WorkflowRequest>();
  const commands = yield* Queue.unbounded<object>();
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const looks = yield* Queue.unbounded<void>();
  const chat: Array<object> = [];
  const secrets = new Map<string, Uint8Array>();
  const state = { waits: true };
  const id = RuntimeRequestId.make("request");

  /** Puts a card from the Workflows app in the chat, dated now, as Graph shows it. */
  const postCard = Effect.fnUntraced(function* (content: object) {
    chat.unshift({
      id: `message-${chat.length}`,
      createdDateTime: DateTime.formatIso(yield* DateTime.now),
      from: { application: { displayName: "Workflows" } },
      body: { contentType: "html", content: "" },
      attachments: [
        {
          id: "card",
          contentType: "application/vnd.microsoft.card.adaptive",
          content: encodeJson(content),
        },
      ],
    });
  });

  /** Simulates the user pressing Send on a card, which posts its receipt with the form data. */
  const submit = (request: WorkflowRequest, inputs: Readonly<Record<string, unknown>>) => {
    const alertId = request.card.actions?.find((action) => action.type === "Action.Submit")?.data
      ?.alertId;
    return postCard({
      ...request.receipt,
      fallbackText: encodeJson({ ...inputs, ...(alertId === undefined ? {} : { alertId }) }),
    });
  };

  const microsoft = HttpClient.make((request) =>
    Effect.gen(function* () {
      const answer = (body: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, new Response(encodeJson(body), { status }));
      if (request.url === WEBHOOK && request.body._tag === "Uint8Array") {
        const body = decodeJson(new TextDecoder().decode(request.body.body)) as WorkflowRequest;
        expect(body.recipient).toBe("alex@example.com");
        expect(request.headers.authorization).toBe("Bearer workflow");
        yield* postCard(body.card);
        yield* Queue.offer(sent, body);
        return answer({}, 202);
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      return new URL(request.url).pathname.endsWith("/me/chats")
        ? answer({
            value: [
              {
                id: "19:workflows",
                chatType: "oneOnOne",
                lastMessagePreview: { createdDateTime: now },
              },
            ],
          })
        : answer({ value: chat });
    }),
  );

  const pendingRuntimeRequest = {
    id,
    kind: kind === "secret" ? "user_input" : kind,
    ...(kind === "secret" ? { userOnly: true } : {}),
  };
  const threads = {
    getAgentAwarenessSnapshot: (only?: ThreadId) =>
      Effect.sync(() => {
        if (only !== undefined) Queue.offerUnsafe(looks, undefined);
        return {
          threads:
            only === undefined
              ? []
              : [
                  {
                    id: threadId,
                    title: "Winter sweep",
                    archivedAt: null,
                    lineage: { rootThreadId: threadId, parentThreadId: null },
                    activityRunStatus: "running",
                    pendingBackgroundTasks: [],
                    pendingRuntimeRequest: state.waits ? pendingRuntimeRequest : null,
                  },
                ],
        };
      }),
    streamReactorEvents: () => Stream.fromQueue(events),
    getThreadRecords: () =>
      Effect.sync(() => ({
        thread: { projectId: ProjectId.make("project") },
        runtimeRequests: state.waits && kind !== "secret" ? [{ id, kind }] : [],
        turnItems: [
          kind === "secret"
            ? { id, type: "secret_request", label: "Tenant password", reason: "To sign in" }
            : items[kind],
        ],
      })),
    hasReceipt: () => Effect.succeed(false),
    dispatch: (command: OrchestrationV2ServerCommand) => Queue.offer(commands, command),
    sendToThread: (message: object) => Queue.offer(commands, message),
  } as unknown as ThreadManagement.ThreadManagementService["Service"];

  const layer = ThreadAlerts.layer.pipe(
    Layer.provideMerge(TeamsAlerts.layer),
    Layer.provide(Teams.layer),
    Layer.provide(
      Layer.mergeAll(
        NodeCrypto.layer,
        ServerSettings.layerTest({ teams: { sendFrom: here } }),
        Layer.succeed(HttpClient.HttpClient, microsoft),
        Layer.succeed(ThreadManagement.ThreadManagementService, threads),
        Layer.succeed(TeamsSignIn.TeamsSignIn, {
          access: Effect.succeed({
            accessToken: "token",
            userId: "alex",
            account: { name: "Alex", email: "alex@example.com" },
          }),
          workflowToken: Effect.succeed("workflow"),
        } as unknown as TeamsSignIn.TeamsSignIn["Service"]),
        Layer.succeed(ServerSecretStore.ServerSecretStore, {
          get: (name: string) => Effect.sync(() => Option.fromUndefinedOr(secrets.get(name))),
          set: (name: string, value: Uint8Array) =>
            Effect.sync(() => void secrets.set(name, value)),
          remove: (name: string) => Effect.sync(() => void secrets.delete(name)),
        } as unknown as ServerSecretStore.ServerSecretStore["Service"]),
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(here),
        } as ServerEnvironment.ServerEnvironment["Service"]),
        Layer.succeed(PeerMcpClient.PeerMcpClient, {
          call: () => Effect.die("No linked machine sends here"),
        } as unknown as PeerMcpClient.PeerMcpClient["Service"]),
      ),
    ),
  );
  const context = yield* Layer.build(layer);
  const turningOn = yield* TeamsAlerts.TeamsAlerts.pipe(
    Effect.flatMap((alerts) => alerts.turnOn(WEBHOOK)),
    Effect.provide(context),
    Effect.forkScoped,
  );
  yield* Queue.take(sent);
  yield* TestClock.adjust("3 seconds");
  yield* Fiber.join(turningOn);
  yield* ThreadAlerts.ThreadAlerts.pipe(
    Effect.flatMap((service) => service.start()),
    Effect.provide(context),
  );

  /** Resolves once the thread was looked at, so its minute starts before the clock moves. */
  const threadChanged = Effect.gen(function* () {
    yield* Queue.clear(looks);
    yield* Queue.offer(events, {
      type: "runtime-request.updated",
      threadId,
    } as OrchestrationV2DomainEvent);
    yield* Queue.take(looks);
  });
  return { sent, commands, state, submit, threadChanged };
});

it.effect(
  "alerts once about a question open for a minute, and answers it from the card receipt",
  () =>
    Effect.gen(function* () {
      const { sent, commands, submit, threadChanged } = yield* makeHarness("user_input");
      yield* threadChanged;
      yield* TestClock.adjust("59 seconds");
      expect(yield* Queue.size(sent)).toBe(0);
      yield* TestClock.adjust("1 second");
      const alert = yield* Queue.take(sent);
      expect(encodeJson(alert.card)).toContain("Which pump curve?");
      expect(alert.card.actions?.map((action) => action.type)).toEqual([
        "Action.Submit",
        "Action.OpenUrl",
      ]);
      yield* threadChanged;

      // Pressing Send with nothing filled in sends a fresh card so the user can finish answering.
      yield* submit(alert, {});
      yield* TestClock.adjust("15 seconds");
      const resent = yield* Queue.take(sent);
      expect(encodeJson(resent.card)).toContain("left blank");

      yield* submit(resent, { choice0: "1", text0: null });
      yield* TestClock.adjust("15 seconds");
      expect(yield* Queue.takeAll(commands)).toMatchObject([
        { type: "runtime-request.respond", answers: { curve: "curve-2024" }, createdBy: "user" },
      ]);
      expect(yield* Queue.size(sent)).toBe(0);
    }),
);

it.effect("sends nothing about a wait that ends within a minute", () =>
  Effect.gen(function* () {
    const { sent, state, threadChanged } = yield* makeHarness("user_input");
    yield* threadChanged;
    yield* TestClock.adjust("30 seconds");
    state.waits = false;
    yield* TestClock.adjust(Duration.minutes(5));
    expect(yield* Queue.size(sent)).toBe(0);
  }),
);

it.effect.each(["command", "secret"] as const)(
  "a %s wait carries no Send button and keeps details out of Teams",
  (kind) =>
    Effect.gen(function* () {
      const { sent, threadChanged } = yield* makeHarness(kind);
      yield* threadChanged;
      yield* TestClock.adjust("1 minute");
      const alert = yield* Queue.take(sent);
      expect(encodeJson(alert.card)).not.toContain("abc123");
      expect(alert.card.actions?.map((action) => action.type)).toEqual(["Action.OpenUrl"]);
    }),
);
