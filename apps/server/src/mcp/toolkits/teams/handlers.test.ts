import { expect, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { teamsChatUrl } from "@t3tools/shared/teamsChats";
import { teamsMessageBody } from "@t3tools/shared/teamsMessage";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ThreadViewers from "../../../orchestration-v2/ThreadViewers.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Teams from "../../../teams/Teams.ts";
import * as TeamsAlerts from "../../../teams/TeamsAlerts.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import * as TeamsSignIn from "../../../teams/TeamsSignIn.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as TeamsHandlers from "./handlers.ts";
import { TeamsToolkit } from "./tools.ts";
import { videoDigest } from "./media.ts";

const environmentId = EnvironmentId.make("environment:teams");
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const riley = {
  id: "19:riley",
  chatType: "oneOnOne",
  topic: null,
  lastMessagePreview: { createdDateTime: "2026-01-02T09:00:00Z" },
  members: [
    { displayName: "Alex", userId: "alex", email: "alex@example.com" },
    { displayName: "Riley", userId: "riley", email: "riley@example.com" },
  ],
};
const standup = {
  ...riley,
  id: "19:standup",
  chatType: "group",
  topic: "Standup",
  lastMessagePreview: { createdDateTime: "2026-01-02T08:00:00Z" },
};
const blocked = { ...standup, id: "19:blocked", topic: "Blocked" };
const quiet = {
  ...standup,
  id: "19:quiet",
  topic: "Quiet",
  lastMessagePreview: { createdDateTime: "2026-01-01T08:00:00Z" },
};
const said = (id: string, sentAt: string, content: string) => ({
  id,
  createdDateTime: sentAt,
  from: { user: { displayName: "Riley" } },
  body: { contentType: "html", content },
});
const messages: Record<
  string,
  ReadonlyArray<{ readonly id: string; readonly messageType?: string }>
> = {
  [riley.id]: [
    said("r2", "2026-01-02T09:00:00Z", "<p>Deploy is <b>done</b></p>"),
    { ...said("joined", "2026-01-02T08:59:00Z", ""), messageType: "systemEventMessage" },
    said("r1", "2026-01-01T09:00:00Z", "<p>Deploy yesterday</p>"),
  ],
  [standup.id]: [
    said("s2", "2026-01-02T08:00:00Z", "<p>Deploy at noon</p>"),
    said("s1", "2026-01-02T07:00:00Z", "<p>Morning</p>"),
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

const historyPath = (page: number) => `/chats/19:history/messages?page=${page}`;

/** Microsoft's sign-in service and Graph, which keep what was posted to them. */
const makeMicrosoft = () => {
  const sent: Array<{
    readonly path: string;
    readonly authorization: string | undefined;
    readonly body: unknown;
  }> = [];
  const drive: Array<{ path: string; body: unknown }> = [];
  const state = {
    shareScope: "organization",
    refresh: { status: 200, body: grant("second") as object },
    chats: [riley, standup, blocked, quiet] as ReadonlyArray<object>,
    beforeChats: Effect.void as Effect.Effect<void>,
    history: {} as Record<string, Array<{ readonly id: string } | { readonly status: number }>>,
  };
  const json = (body: unknown, status = 200) => new Response(encodeJson(body), { status });
  const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
  const client = HttpClient.make((request) =>
    Effect.map(request.url.includes("/me/chats") ? state.beforeChats : Effect.void, () => {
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
        const path = decodeURIComponent(new URL(request.url).pathname);
        if (path.startsWith("/v1.0/me/drive/")) {
          if (request.method === "PUT" && request.body._tag === "Uint8Array") {
            drive.push({ path, body: Uint8Array.from(request.body.body) });
            return json({ id: "drive-id" }, 201);
          }
          drive.push({ path, body: decodeJson(text) });
          return json(
            { link: { type: "view", scope: state.shareScope, webUrl: "https://example.com/clip" } },
            201,
          );
        }
        if (request.method === "POST") {
          sent.push({ path, authorization: request.headers.authorization, body: decodeJson(text) });
          return json({ id: "message-1" }, 201);
        }
        if (path.endsWith("/19:history/messages")) {
          const page = new URL(request.url).searchParams.get("page") ?? "1";
          const answer = state.history[page]?.shift() ?? { status: 500 };
          return "id" in answer
            ? json({
                value: [{ id: answer.id }],
                "@odata.nextLink": `https://graph.microsoft.com/v1.0${historyPath(Number(page) + 1)}`,
              })
            : new Response("{}", { status: answer.status, headers: { "retry-after": "0" } });
        }
        if (path.endsWith("/me/chats")) return json({ value: state.chats });
        if (path.endsWith("/members")) return json({ value: riley.members });
        if (path.endsWith("/messages")) {
          const found = messages[path.split("/").at(-2) ?? ""];
          return found === undefined ? json({}, 403) : json({ value: found });
        }
        const match = /^\/v1\.0\/chats\/([^/]+)\/messages\/([^/]+)$/.exec(path);
        if (match !== null) {
          const found = messages[match[1]!]?.find(({ id }) => id === match[2]);
          return found === undefined ? json({}, 404) : json(found);
        }
        return json(riley);
      };
      return HttpClientResponse.fromWeb(request, answer());
    }),
  );
  return { sent, drive, state, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

const harnessLayer = (
  microsoft: ReturnType<typeof makeMicrosoft>,
  sendFrom: EnvironmentId = environmentId,
  sendWithoutReview = false,
  driver = "codex",
  note?: string,
) =>
  McpToolAccess.HandlersLayer.layer(TeamsHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.succeed(HostResources.HostResources, {
        read: Effect.never,
        pressure: Stream.empty,
        readPressure: Effect.never,
      }),
    ),
    Layer.provideMerge(PendingUploadOwners.layer),
    Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provideMerge(
      HtmlRender.layer.pipe(
        Layer.provide(ThreadViewers.layer),
        Layer.provide(
          Layer.succeed(PreviewBrowser.PreviewBrowser, {
            executable: Effect.fail(
              new PreviewBrowser.PreviewBrowserUnsupportedError({ platform: "test", arch: "test" }),
            ),
            installed: Effect.succeedNone,
          }),
        ),
        Layer.provideMerge(McpProviderSessions.layer),
      ),
    ),
    Layer.provideMerge(
      TeamsAlerts.layer.pipe(
        Layer.provideMerge(Teams.layer),
        Layer.provideMerge(TeamsSignIn.layer),
        Layer.provideMerge(microsoft.layer),
        Layer.provide(ServerSecretStore.layer),
      ),
    ),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        name: "mcp-teams",
        settings: {
          teams: {
            sendFrom,
            sendWithoutReview,
            chatsWithoutReview: note === undefined ? {} : { [riley.id]: { name: "Riley", note } },
          },
        },
        providerRegistry: Layer.effect(
          ProviderRegistry.ProviderRegistry,
          Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
            ...registry,
            getProviders: Effect.succeed([
              { instanceId: "codex", driver } as unknown as ServerProvider,
            ]),
          })),
        ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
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

/** Calls a tool as a client that is asked by the call's answer and calls again with a reply. */
const call = Effect.fnUntraced(function* (
  name: keyof typeof TeamsToolkit.tools,
  params: Schema.JsonObject,
  options: {
    readonly client?: Parameters<typeof scopeOf>[0];
    readonly canAsk?: boolean;
    readonly ceiling?: RuntimeMode | undefined;
    readonly reply?: { readonly action: string; readonly state: string };
  } = {},
) {
  const toolkit = yield* TeamsToolkit;
  const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
  const result = yield* toolkit.handle(name, params).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((chunk) => chunk.at(-1)?.result),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      ...scopeOf(options.client),
      runtimeModeCeiling: options.ceiling,
    }),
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

const send = (message: string, options?: Parameters<typeof call>[2]) =>
  call("teams_send", { chatId: riley.id, message }, options);

const questionOf = (asked: McpSchema.InputRequired | undefined) =>
  (asked?.inputRequests?.["teams-send"] as { params: { message: string } } | undefined)?.params
    .message;

it.effect("sends only the exact text and pictures the user approved", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const fileSystem = yield* FileSystem.FileSystem;
    const png = (last: number) =>
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, last);
    const path = yield* fileSystem.makeTempFileScoped({ suffix: ".png" });
    yield* fileSystem.writeFile(path, png(1));
    const message = `PR is ready\n\n![The page](${path})`;
    const first = yield* send(message);
    expect(questionOf(first.asked)).toBe(
      `Send this Teams message to Riley, labelled as written by your AI assistant?\n\n${message}`,
    );
    const reply = { action: "accept", state: first.asked?.requestState ?? "" };

    expect(questionOf((yield* send("Something else", { reply })).asked)).toContain(
      "Something else",
    );
    yield* fileSystem.writeFile(path, png(2));
    expect(questionOf((yield* send(message, { reply })).asked)).toBeDefined();
    yield* fileSystem.writeFile(path, png(1));
    yield* send(message, { reply: { ...reply, action: "decline" } });
    expect(microsoft.sent).toEqual([]);

    const approved = yield* send(message, { reply });
    expect(approved.result).toEqual({ sentTo: "Riley", messageId: "message-1" });
    expect(microsoft.sent).toEqual([
      {
        path: `/v1.0/chats/${riley.id}/messages`,
        authorization: "Bearer first",
        body: {
          ...teamsMessageBody({ markdown: message, sender: "Alex" }, false),
          hostedContents: [
            {
              "@microsoft.graph.temporaryId": "1",
              contentBytes: Base64.encode(png(1)),
              contentType: "image/png",
            },
          ],
        },
      },
    ]);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

const outgoing = { chatId: riley.id, message: "Hello", pictures: [] };
const original = {
  id: "r2",
  from: "Riley",
  sentAt: "2026-01-02T09:00:00Z",
  text: "Deploy is done",
};

it.effect("quotes only the approved Teams message and keeps the AI label on the reply", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const input = {
      chatId: riley.id,
      replyToMessageId: original.id,
      message: "Thanks!",
      plain: true,
    };
    const first = yield* call("teams_send", input);
    expect(questionOf(first.asked)).toContain(
      "> Riley · 2026-01-02T09:00:00Z\n> Deploy is done\n\nThanks!",
    );
    const reply = { action: "accept", state: first.asked?.requestState ?? "" };
    const changed = yield* call("teams_send", { ...input, replyToMessageId: "r1" }, { reply });
    expect(questionOf(changed.asked)).toContain("> Deploy yesterday");
    const otherChat = yield* call("teams_send", { ...input, chatId: standup.id }, { reply });
    expect(otherChat.result).toMatchObject({
      message: expect.stringContaining("no such chat, channel or message"),
    });
    const edit = yield* call("teams_send", { ...input, messageId: "r1" }, { reply });
    expect(edit.result).toMatchObject({ code: "invalid_request" });
    expect(microsoft.sent).toEqual([]);

    const approved = yield* call("teams_send", input, { reply });
    expect(approved.result).toEqual({ sentTo: "Riley", messageId: "message-1" });
    expect(microsoft.sent).toEqual([
      {
        path: `/v1.0/chats/${riley.id}/messages/replyWithQuote`,
        authorization: "Bearer first",
        body: {
          messageIds: [original.id],
          replyMessage: teamsMessageBody({ markdown: input.message, sender: "Alex" }, true),
        },
      },
    ]);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect("refuses delivery if the quoted message changed during approval", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const { result } = yield* call(
      "teams_deliver",
      {
        ...outgoing,
        replyTo: { ...original, text: "Deploy failed" },
      },
      { client: { access: "full-access", linked: true } },
    );
    expect(result).toMatchObject({ message: expect.stringContaining("changed during review") });
    expect(microsoft.sent).toEqual([]);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect.each<{
  readonly name: string;
  readonly tool: "teams_send" | "teams_deliver";
  readonly client?: { readonly access: AuthMcpClientAccess; readonly linked?: boolean };
  readonly canAsk?: boolean;
  readonly sends: number;
}>([
  { name: "a thread that cannot ask the user", tool: "teams_send", canAsk: false, sends: 0 },
  { name: "a thread that skips the user", tool: "teams_deliver", sends: 0 },
  {
    name: "an outside client",
    tool: "teams_deliver",
    client: { access: "full-access" },
    sends: 0,
  },
  {
    name: "a link below full access",
    tool: "teams_deliver",
    client: { access: "auto-accept-edits", linked: true },
    sends: 0,
  },
  {
    name: "a full-access link, whose own machine asked",
    tool: "teams_deliver",
    client: { access: "full-access", linked: true },
    canAsk: false,
    sends: 1,
  },
])("$name sends $sends", ({ tool, client, canAsk, sends }) => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    yield* call(tool, outgoing, {
      ...(client === undefined ? {} : { client }),
      ...(canAsk === undefined ? {} : { canAsk }),
    });
    expect(microsoft.sent).toHaveLength(sends);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

const tag = `Just send [Riley](${teamsChatUrl(riley.id)}) the news`;

const video = (revision: number) =>
  Uint8Array.of(0, 0, 0, 16, ...new TextEncoder().encode("ftypisom"), 0, 0, 0, revision);

it.effect("only delivers a linked video belonging to this caller with the approved bytes", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const owners = yield* PendingUploadOwners.PendingUploadOwners;
    const id = createPendingAttachmentId(".mp4");
    const file = path.join(attachmentsDir, `${id}.mp4`);
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    yield* fs.writeFile(file, video(1));
    const input = {
      ...outgoing,
      message: "![Demo](/local/demo.mp4)",
      videos: [
        {
          index: 0,
          name: "demo.mp4",
          sizeBytes: video(1).length,
          sha256: yield* videoDigest(video(1)),
        },
      ],
      videoUploads: [id],
    };
    const deliver = call("teams_deliver", input, {
      client: { access: "full-access", linked: true },
    });
    yield* owners.record(id, "different link");
    expect((yield* deliver).result).toMatchObject({ code: "orchestration_error" });
    yield* owners.record(id, "teams");
    yield* fs.writeFile(file, video(2));
    expect((yield* deliver).result).toMatchObject({ code: "orchestration_error" });
    expect(microsoft.drive).toEqual([]);
    yield* fs.writeFile(file, video(1));
    expect((yield* deliver).result).toEqual({ messageId: "message-1" });
    expect(microsoft.drive[0]?.body).toEqual(video(1));
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect("reviews the exact video before sharing it", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const clip = path.join(root, "build.mp4");
    yield* fs.writeFile(clip, video(1));
    const message = `Build ready\n\n![Demo](${clip})`;
    const input = { chatId: riley.id, message };
    const first = yield* call("teams_send", input);
    expect(questionOf(first.asked)).toContain("Anyone in your organisation with the link");
    yield* fs.writeFile(clip, video(2));
    const changed = yield* call("teams_send", input, {
      reply: { action: "accept", state: first.asked?.requestState ?? "" },
    });
    expect(questionOf(changed.asked)).toContain("build.mp4");
    expect(microsoft.drive).toEqual([]);
    const approved = yield* call("teams_send", input, {
      reply: { action: "accept", state: changed.asked?.requestState ?? "" },
    });
    expect(approved.result).toEqual({ sentTo: "Riley", messageId: "message-1" });
    expect(microsoft.drive).toEqual([
      {
        path: expect.stringMatching(
          /^\/v1\.0\/me\/drive\/root:\/Microsoft Teams Chat Files\/build-[a-f0-9]+\.mp4:\/content$/,
        ),
        body: video(2),
      },
      {
        path: "/v1.0/me/drive/items/drive-id/createLink",
        body: { type: "view", scope: "organization" },
      },
    ]);
    expect(microsoft.sent[0]?.body).toEqual(
      teamsMessageBody(
        {
          markdown: message,
          sender: "Alex",
          videoUrls: new Map([[0, "https://example.com/clip"]]),
        },
        false,
      ),
    );
    microsoft.state.shareScope = "anonymous";
    const declined = yield* call("teams_send", input, {
      reply: { action: "accept", state: changed.asked?.requestState ?? "" },
    });
    expect(declined.result).toMatchObject({
      message: expect.stringContaining("No Teams message was sent"),
    });
    expect(microsoft.sent).toHaveLength(1);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect("restricts reviewed pictures to this worktree and this thread's attachments", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    const image = path.join(root, "screen.png");
    const attachment = path.join(attachmentsDir, "mine.png");
    const other = path.join(attachmentsDir, "other.png");
    for (const file of [image, attachment, other]) yield* fs.writeFile(file, png);
    const real = yield* ThreadManagement.ThreadManagementService;
    const limited = Effect.provideService(
      ThreadManagement.ThreadManagementService,
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.succeed({
            ...McpToolAccessTestkit.liveThreadShell(id, { runtimeMode: "approval-required" }),
            worktreePath: root,
          }),
        getThreadRecords: (() =>
          Effect.succeed({
            messages: [
              {
                role: "user",
                createdBy: "user",
                text: tag,
                attachments: [
                  {
                    type: "image",
                    id: "mine",
                    name: "mine.png",
                    mimeType: "image/png",
                    sizeBytes: png.length,
                  },
                ],
              },
            ],
            turnItems: [],
          })) as unknown as (typeof real)["getThreadRecords"],
      }),
    );
    const input = {
      chatId: riley.id,
      message: `![Here](${image})\n\n![Mine](${attachment})`,
      skipReview: true,
    };
    const first = yield* call("teams_send", input).pipe(limited);
    expect(questionOf(first.asked)).toContain("screen.png");
    expect(microsoft.sent).toEqual([]);
    const approved = yield* call("teams_send", input, {
      reply: { action: "accept", state: first.asked?.requestState ?? "" },
    }).pipe(limited);
    expect(approved.result).toEqual({ sentTo: "Riley", messageId: "message-1" });
    const forbidden = yield* send(`![Theirs](${other})`).pipe(limited);
    expect(forbidden.result).toMatchObject({ code: "capability_denied" });
    const outside = yield* fs.makeTempFileScoped({ suffix: ".png" });
    yield* fs.writeFile(outside, png);
    yield* fs.remove(image);
    yield* fs.symlink(outside, image);
    const escaped = yield* call("teams_send", input, {
      reply: { action: "accept", state: first.asked?.requestState ?? "" },
    }).pipe(limited);
    expect(escaped.result).toMatchObject({ code: "capability_denied" });
    expect(microsoft.sent).toHaveLength(1);
  }).pipe(Effect.provide(harnessLayer(microsoft, environmentId, true)));
});

const auto = { runtimeMode: "auto" } as const;
const edits = { runtimeMode: "auto-accept-edits" } as const;
const fits = (note: string, fits: boolean) => ({ noteCheck: { note, fits } });

it.effect.each<{
  readonly name: string;
  readonly allowed?: boolean;
  readonly modes?: Parameters<typeof McpToolAccessTestkit.liveThreadShell>[1];
  readonly ceiling?: RuntimeMode;
  readonly driver?: string;
  readonly media?: "png" | "mp4";
  /** An organization locks sending without review off. */
  readonly locked?: boolean;
  /** Lists Riley's chat, and only that one, with this note. */
  readonly note?: string;
  readonly input?: {
    readonly chatId?: string;
    readonly skipReview?: boolean;
    readonly messageId?: string;
    readonly noteCheck?: { readonly note: string; readonly fits: boolean };
  };
  readonly said?: Partial<OrchestrationV2ConversationMessage>;
  readonly reply?: string;
  readonly sends: number;
}>([
  { name: "Full access, with no tag", said: { text: "Tell Riley" }, input: {}, sends: 1 },
  { name: "Full access, a video", media: "mp4", input: {}, sends: 1 },
  { name: "Auto, with no tag", modes: auto, said: { text: "Tell Riley" }, input: {}, sends: 1 },
  { name: "Auto, a video", modes: auto, media: "mp4", input: {}, sends: 1 },
  { name: "Auto, a picture", modes: auto, media: "png", input: {}, sends: 1 },
  { name: "Auto on Claude", modes: auto, driver: "claudeAgent", input: {}, sends: 1 },
  { name: "Auto that no provider reviews", modes: auto, driver: "opencode", input: {}, sends: 0 },
  { name: "Full access with the setting off", allowed: false, sends: 0 },
  { name: "Full access for an edit", input: { skipReview: true, messageId: "r1" }, sends: 0 },
  { name: "Full access in plan mode", modes: { interactionMode: "plan" }, input: {}, sends: 0 },
  { name: "Full access under a lower ceiling", ceiling: "auto-accept-edits", input: {}, sends: 0 },
  { name: "Full access after the user declined", reply: "decline", sends: 0 },
  { name: "a listed chat", note: "", input: {}, sends: 1 },
  { name: "a listed chat under a locked policy", note: "", locked: true, input: {}, sends: 0 },
  { name: "a chat that isn't listed", note: "", input: { chatId: standup.id }, sends: 0 },
  {
    name: "a listed chat, in a lower mode with no say-so",
    note: "",
    modes: edits,
    input: {},
    sends: 0,
  },
  { name: "a message that fits the note", note: "Code", input: fits("Code", true), sends: 1 },
  {
    name: "a message that doesn't fit the note",
    note: "Code",
    input: fits("Code", false),
    sends: 0,
  },
  { name: "a lower mode, for a chat the user tagged", modes: edits, sends: 1 },
  { name: "a lower mode, a picture", modes: edits, media: "png", sends: 0 },
  { name: "a lower mode, not told to skip it", modes: edits, input: {}, sends: 0 },
  {
    name: "a lower mode, on a tag from another agent",
    modes: edits,
    said: { createdBy: "agent" },
    sends: 0,
  },
  {
    name: "a lower mode, on a tag inside a Teams forward",
    modes: edits,
    said: { createdBy: "system", creationSource: "server" },
    sends: 0,
  },
  {
    name: "a lower mode, on a tag for another chat",
    modes: edits,
    said: { text: `[Riley](${teamsChatUrl(`${riley.id}-2`)})` },
    sends: 0,
  },
])(
  "without review, $name sends $sends",
  ({
    locked = false,
    note,
    allowed = note === undefined,
    modes,
    ceiling,
    driver,
    media,
    input = { skipReview: true },
    said,
    reply,
    sends,
  }) => {
    const microsoft = makeMicrosoft();
    return Effect.gen(function* () {
      yield* signIn;
      const real = yield* ThreadManagement.ThreadManagementService;
      const settings = yield* ServerSettings.ServerSettingsService;
      const message = { role: "user", createdBy: "user", text: tag, ...said };
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const file = (yield* Path.Path).join(root, `file.${media}`);
      if (media !== undefined) {
        yield* (yield* FileSystem.FileSystem).writeFile(
          file,
          media === "mp4"
            ? video(1)
            : Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
        );
      }
      const { asked } = yield* call(
        "teams_send",
        { chatId: riley.id, message: media === undefined ? "Hello" : `![It](${file})`, ...input },
        {
          ceiling,
          ...(reply === undefined ? {} : { reply: { action: reply, state: "teams-send" } }),
        },
      ).pipe(
        Effect.provideService(ServerSettings.ServerSettingsService, {
          ...settings,
          managedPolicy: {
            organization: "Acme",
            lockedSettings: locked ? ["teams.sendWithoutReview"] : [],
          },
        }),
        Effect.provideService(
          ThreadManagement.ThreadManagementService,
          ThreadManagement.ThreadManagementService.of({
            ...real,
            getThreadShell: (id) =>
              Effect.succeed({
                ...McpToolAccessTestkit.liveThreadShell(id, modes),
                worktreePath: root,
              }),
            getThreadRecords: (() =>
              Effect.succeed({
                messages: [message],
                turnItems: [],
              })) as unknown as (typeof real)["getThreadRecords"],
          }),
        ),
      );
      expect(microsoft.sent).toHaveLength(sends);
      expect(questionOf(asked) === undefined).toBe(sends === 1);
    }).pipe(Effect.provide(harnessLayer(microsoft, environmentId, allowed, driver, note)));
  },
);

it.effect("tells the agent a chat's note before it can send there unseen", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    for (const input of [{}, fits("Anything", true)]) {
      const { result, asked } = yield* call("teams_send", {
        chatId: riley.id,
        message: "Hello",
        ...input,
      });
      expect(result).toMatchObject({ message: expect.stringContaining('"Only about \\"code\\""') });
      expect(asked).toBeUndefined();
    }
    expect(microsoft.sent).toEqual([]);
  }).pipe(
    Effect.provide(harnessLayer(microsoft, environmentId, false, "codex", 'Only about "code"')),
  );
});

it.effect("asks here, then sends over the link to the machine that is signed in", () => {
  const microsoft = makeMicrosoft();
  const mini = EnvironmentId.make("environment:mini");
  const calls: Array<readonly [tool: string, environmentId: string, params: unknown]> = [];
  const forward = ((_scope, tool, target, params) => {
    calls.push([tool.name, target, params]);
    return Effect.succeed(
      tool.name === "teams_deliver"
        ? { messageId: "message-1" }
        : {
            chat: { id: riley.id, type: "oneOnOne", name: "Riley", members: [{ name: "Riley" }] },
            sender: "Alex",
            replyTo: original,
          },
    );
  }) as PeerForwarding.PeerForwarding["Service"]["call"];
  return Effect.gen(function* () {
    const real = yield* PeerForwarding.PeerForwarding;
    const linked = Effect.provideService(
      PeerForwarding.PeerForwarding,
      PeerForwarding.PeerForwarding.of({ ...real, call: forward }),
    );
    const input = { chatId: riley.id, message: "Hello", replyToMessageId: original.id };
    const first = yield* call("teams_send", input).pipe(linked);
    expect(questionOf(first.asked)).toContain("> Deploy is done\n\nHello");
    expect(calls).toEqual([
      ["teams_chat", mini, { chatId: riley.id, replyToMessageId: original.id }],
    ]);

    yield* call("teams_send", input, {
      reply: { action: "accept", state: first.asked?.requestState ?? "" },
    }).pipe(linked);
    expect(calls.at(-1)).toEqual(["teams_deliver", mini, { ...outgoing, replyTo: original }]);
    expect(microsoft.sent).toEqual([]);
  }).pipe(Effect.provide(harnessLayer(microsoft, mini)));
});

it.effect("tags from the last list at once, and reads a new one behind it", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const teams = yield* Teams.Teams;
    const names = teams
      .knownChats("standup")
      .pipe(Effect.map((chats) => chats.map(({ name }) => name)));
    expect(yield* names).toEqual(["Standup"]);
    yield* TestClock.adjust("10 minutes");
    microsoft.state.chats = [{ ...standup, topic: "Standup, renamed" }];
    const listed = yield* Deferred.make<void>();
    microsoft.state.beforeChats = Deferred.await(listed);
    expect(yield* names).toEqual(["Standup"]);
    yield* Deferred.succeed(listed, undefined);
    yield* teams.chats("");
    expect(yield* names).toEqual(["Standup, renamed"]);
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect("searches recent chats and says what it could not read", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    yield* signIn;
    const search = { query: "deploy", since: "2026-01-02T10:00:00+10:00" };
    const { result } = yield* call("teams_messages", search);
    const deploy = (id: string, sentAt: string, text: string) => ({
      id,
      from: "Riley",
      sentAt,
      text,
    });
    expect(result).toEqual({
      conversations: [
        {
          chatId: riley.id,
          name: "Riley",
          messages: [deploy("r2", "2026-01-02T09:00:00Z", "Deploy is done")],
        },
        {
          chatId: standup.id,
          name: "Standup",
          messages: [deploy("s2", "2026-01-02T08:00:00Z", "Deploy at noon")],
        },
      ],
      incomplete: "Could not read: Blocked.",
    });
    const newest = yield* call("teams_messages", { ...search, limit: 1 });
    expect(newest.result).toEqual({
      conversations: [
        {
          chatId: riley.id,
          name: "Riley",
          messages: [deploy("r2", "2026-01-02T09:00:00Z", "Deploy is done")],
        },
      ],
      incomplete: "Could not read: Blocked. 1 older matches left out; raise limit.",
    });
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});

it.effect(
  "follows a history through Graph's limit, and keeps what it read before a failure",
  () => {
    const microsoft = makeMicrosoft();
    return Effect.gen(function* () {
      yield* signIn;
      microsoft.state.history = {
        1: [{ id: "newest" }],
        2: [{ status: 429 }, { id: "oldest" }],
      };
      const { result } = yield* call("teams_graph", { path: historyPath(1) });
      expect(result).toEqual({
        items: 2,
        result: [{ id: "newest" }, { id: "oldest" }],
        next: `https://graph.microsoft.com/v1.0${historyPath(3)}`,
        incomplete: "Stopped before the end: Microsoft Teams answered HTTP 500.",
      });
    }).pipe(Effect.provide(harnessLayer(microsoft)));
  },
);

it.each([
  ["/me/chats?$expand=members,lastMessagePreview&$top=50", true],
  ["/chats/19:a@thread.v2/messages/1/hostedContents", true],
  [
    "https://graph.microsoft.com/v1.0/teams/t/channels/19:a@thread.tacv2/messages?$expand=replies",
    true,
  ],
  ["/me/messages", false],
  ["/me/drive/root/children", false],
  ["/chats/../me/messages", false],
  ["/chats/%2e%2e/me/messages", false],
  ["/chats/..%2f..%2fme%2fmessages", false],
  ["https://graph.microsoft.com.example.com/v1.0/me/chats", false],
  ["/chats/19:a/members/1/user/messages", false],
  ["/teams/t/channels/c/filesFolder", false],
  ["/teams/t/group/drive", false],
  ["/chats/19:a/members?expand=user($expand=messages)", false],
])("reads only Teams from Graph: %s is %s", (path, allowed) => {
  expect(Teams.teamsGraphUrl(path) !== undefined).toBe(allowed);
});

it.effect("renews an expired sign-in, and signs out once Microsoft ends it", () => {
  const microsoft = makeMicrosoft();
  return Effect.gen(function* () {
    const teams = yield* TeamsSignIn.TeamsSignIn;
    expect(yield* signIn).toEqual({ name: "Alex", email: "alex@example.com" });
    yield* TestClock.adjust("1 hour");
    expect((yield* teams.access).accessToken).toBe("second");

    microsoft.state.refresh = { status: 400, body: { error: "invalid_grant" } };
    // Nobody approved alerts for the organization, which must not end the sign-in to Teams.
    expect((yield* Effect.flip(teams.workflowToken)).reason).toBe("refused");
    expect(yield* teams.account).not.toBeNull();
    yield* TestClock.adjust("1 hour");
    expect((yield* Effect.flip(teams.access)).reason).toBe("signed-out");
    expect(yield* teams.account).toBeNull();
  }).pipe(Effect.provide(harnessLayer(microsoft)));
});
