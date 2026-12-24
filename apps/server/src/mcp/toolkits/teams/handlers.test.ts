import { expect, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { teamsMessageHtml } from "@t3tools/shared/teamsMessage";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as Teams from "../../../teams/Teams.ts";
import * as TeamsSignIn from "../../../teams/TeamsSignIn.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as TeamsHandlers from "./handlers.ts";
import { TeamsToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:teams");
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const riley = {
  id: "19:riley",
  chatType: "oneOnOne",
  topic: null,
  members: [
    { displayName: "Alex", userId: "alex" },
    { displayName: "Riley", userId: "riley" },
  ],
};

const claims = Base64Url.encode(
  encodeJson({ oid: "alex", name: "Alex", preferred_username: "alex@example.com" }),
);
const grant = (accessToken: string) => ({
  access_token: accessToken,
  refresh_token: `refresh-${accessToken}`,
  expires_in: 3_600,
  id_token: `header.${claims}.signature`,
});

/** Microsoft's sign-in service and Graph, which keep what was posted to them. */
const makeMicrosoft = () => {
  const sent: Array<{ readonly authorization: string | undefined; readonly body: unknown }> = [];
  const state = { refresh: { status: 200, body: grant("second") as object } };
  const json = (body: unknown, status = 200) => new Response(encodeJson(body), { status });
  const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const text =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      const answer = () => {
        if (request.url.endsWith("/devicecode")) {
          return json({
            device_code: "device",
            user_code: "CODE",
            verification_uri: "https://login.example.com/device",
            expires_in: 900,
            interval: 5,
          });
        }
        if (request.url.endsWith("/token")) {
          return text.includes("refresh_token")
            ? json(state.refresh.body, state.refresh.status)
            : json(grant("first"));
        }
        if (request.method === "POST") {
          sent.push({ authorization: request.headers.authorization, body: decodeJson(text) });
          return json({ id: "message-1" }, 201);
        }
        return json(riley);
      };
      return HttpClientResponse.fromWeb(request, answer());
    }),
  );
  return { sent, state, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

const harnessLayer = (
  microsoft: ReturnType<typeof makeMicrosoft>,
  sendFrom: EnvironmentId = environmentId,
) =>
  McpToolAccess.HandlersLayer.layer(TeamsHandlers.layer).pipe(
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provideMerge(
      Teams.layer.pipe(
        Layer.provideMerge(TeamsSignIn.layer),
        Layer.provide(microsoft.layer),
        Layer.provide(ServerSecretStore.layer),
      ),
    ),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        name: "mcp-teams",
        settings: { teams: { sendFrom } },
      }),
    ),
  );

const signIn = Effect.gen(function* () {
  const teams = yield* TeamsSignIn.TeamsSignIn;
  yield* teams.start;
  yield* TestClock.adjust("5 seconds");
  return yield* teams.wait;
});

const scopeOf = (
  client?: Pick<McpInvocationContext.McpClientCaller, "access" | "linked">,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "teams",
  thread:
    client === undefined
      ? {
          threadId: ThreadId.make("thread:teams"),
          providerSessionId: "provider:teams",
          providerInstanceId: ProviderInstanceId.make("codex"),
        }
      : undefined,
  client: client === undefined ? undefined : { sessionId: "client", label: "Client", ...client },
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

/** Calls `teams_send` as a client that is asked by the call's answer and calls again with a reply. */
const send = Effect.fnUntraced(function* (
  message: string,
  options: {
    readonly client?: Parameters<typeof scopeOf>[0];
    readonly canAsk?: boolean;
    readonly reply?: { readonly action: string; readonly state: string };
  } = {},
) {
  const toolkit = yield* TeamsToolkit;
  const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
  const result = yield* toolkit.handle("teams_send", { chatId: riley.id, message }).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((chunk) => chunk.at(-1)?.result),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(options.client)),
    Effect.provideService(McpClientInput.McpClientInput, { request }),
    Effect.provideService(
      McpSchema.McpRequestContext,
      McpSchema.McpRequestContext.of({
        clientId: 1,
        protocolVersion: "2026-07-28",
        clientCapabilities: new McpSchema.ClientCapabilities(
          options.canAsk === false ? {} : { elicitation: {} },
        ),
        ...(options.reply === undefined
          ? {}
          : {
              inputResponses: { "teams-send": { action: options.reply.action } },
              requestState: options.reply.state,
            }),
      }),
    ),
  );
  return { result, asked: yield* Ref.get(request) };
});

const questionOf = (asked: McpSchema.InputRequired | undefined) =>
  (asked?.inputRequests?.["teams-send"] as { params: { message: string } } | undefined)?.params
    .message;

it.effect("sends only the exact text the user approved", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const first = yield* send("PR is ready");
    expect(questionOf(first.asked)).toBe(
      "Send this Teams message to Riley, labelled as written by your AI assistant?\n\nPR is ready",
    );
    expect(microsoft.sent).toEqual([]);

    const state = first.asked?.requestState ?? "";
    const changed = yield* send("Something else", { reply: { action: "accept", state } });
    expect(questionOf(changed.asked)).toContain("Something else");
    yield* send("PR is ready", { reply: { action: "decline", state } });
    expect(microsoft.sent).toEqual([]);

    const approved = yield* send("PR is ready", { reply: { action: "accept", state } });
    expect(approved.result).toEqual({ sentTo: "Riley", messageId: "message-1" });
    expect(microsoft.sent).toEqual([
      {
        authorization: "Bearer first",
        body: { body: { contentType: "html", content: teamsMessageHtml("PR is ready", "Alex") } },
      },
    ]);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect.each<{
  readonly name: string;
  readonly client?: { readonly access: AuthMcpClientAccess; readonly linked?: boolean };
  readonly canAsk?: boolean;
  readonly sends: number;
}>([
  { name: "a thread that cannot ask the user", canAsk: false, sends: 0 },
  { name: "an outside client", client: { access: "full-access" }, sends: 0 },
  {
    name: "a link below full access",
    client: { access: "auto-accept-edits", linked: true },
    sends: 0,
  },
  {
    name: "a full-access link, whose own machine asked",
    client: { access: "full-access", linked: true },
    canAsk: false,
    sends: 1,
  },
])("$name sends $sends", ({ client, canAsk, sends }) => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    yield* send("Hello", {
      ...(client === undefined ? {} : { client }),
      ...(canAsk === undefined ? {} : { canAsk }),
    });
    expect(microsoft.sent).toHaveLength(sends);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect("asks here, then sends over the link to the machine that is signed in", () => {
  const microsoft = makeMicrosoft();
  const mini = EnvironmentId.make("environment:mini");
  const calls: Array<readonly [tool: string, environmentId: string, params: unknown]> = [];
  const call = ((_scope, tool, target, params) => {
    calls.push([tool.name, target, params]);
    return Effect.succeed(
      tool.name === "teams_send"
        ? { sentTo: "Riley", messageId: "message-1" }
        : { id: riley.id, type: "oneOnOne", name: "Riley", members: ["Riley"] },
    );
  }) as PeerForwarding.PeerForwarding["Service"]["call"];
  return Effect.gen(function* () {
    const real = yield* PeerForwarding.PeerForwarding;
    const linked = Effect.provideService(
      PeerForwarding.PeerForwarding,
      PeerForwarding.PeerForwarding.of({ ...real, call }),
    );
    const first = yield* send("Hello").pipe(linked);
    expect(questionOf(first.asked)).toBe(
      "Send this Teams message to Riley, labelled as written by your AI assistant?\n\nHello",
    );
    expect(calls.map(([tool]) => tool)).toEqual(["teams_chat"]);

    yield* send("Hello", {
      reply: { action: "accept", state: first.asked?.requestState ?? "" },
    }).pipe(linked);
    expect(calls.at(-1)).toEqual(["teams_send", mini, { chatId: riley.id, message: "Hello" }]);
    expect(microsoft.sent).toEqual([]);
  }).pipe(Effect.provide(harnessLayer(microsoft, mini)));
});

it.effect("renews an expired sign-in, and signs out once Microsoft ends it", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    const teams = yield* TeamsSignIn.TeamsSignIn;
    expect(yield* signIn).toEqual({ name: "Alex", email: "alex@example.com" });
    yield* TestClock.adjust("1 hour");
    expect((yield* teams.access).accessToken).toBe("second");

    microsoft.state.refresh = { status: 400, body: { error: "invalid_grant" } };
    yield* TestClock.adjust("1 hour");
    expect((yield* Effect.flip(teams.access)).reason).toBe("signed-out");
    expect(yield* teams.account).toBeNull();
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});
