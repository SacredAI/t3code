import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { teamsChatUrl } from "@t3tools/shared/teamsChats";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as TeamsHandlers from "../mcp/toolkits/teams/handlers.ts";
import { TeamsToolkit } from "../mcp/toolkits/teams/tools.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Teams from "./Teams.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import * as TeamsForwards from "./TeamsForwards.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const effort = { id: "reasoningEffort", value: "high" };
const chosen = { instanceId, model: "alternate", options: [effort] };
const unsafe = {
  ...chosen,
  options: [
    { id: "agent", value: "plan" },
    { id: "thinking", value: "bypass" },
    { id: "_t3/session-mode", value: "auto" },
    effort,
  ],
};
const host = Layer.succeed(HostResources.HostResources, {
  read: Effect.succeed({
    sampledAt: 0,
    cpuUtilization: 0.5,
    cpuCount: 2,
    totalMemoryBytes: 100,
    availableMemoryBytes: 50,
  }),
  pressure: Stream.empty,
  readPressure: Effect.never,
});
const support = (
  environmentDescriptor = descriptorOf("env-local", "Here"),
  efforts = ["high", "low"],
) =>
  McpToolkitSupport.makeMcpTestBaseLayer({
    environmentDescriptor,
    settings: { teams: { sendFrom: EnvironmentId.make("env-local") } },
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("No provider process in this test"),
      },
    ]),
    providerRegistry: ProviderRegistryMock.layer([
      {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        version: null,
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00Z",
        models: [
          { slug: "test", name: "Test", isCustom: false, capabilities: null },
          {
            slug: "alternate",
            name: "Alternate",
            isCustom: false,
            capabilities: {
              optionDescriptors: [
                {
                  id: "thinking",
                  label: "Mode",
                  type: "select",
                  role: "mode",
                  options: [{ id: "bypass", label: "Bypass" }],
                },
                {
                  id: "reasoningEffort",
                  label: "Effort",
                  type: "select",
                  options: efforts.map((id) => ({ id, label: id })),
                },
              ],
            },
          },
        ],
        slashCommands: [],
        skills: [],
      },
    ]),
  });

const inbox = Effect.gen(function* () {
  const secret = yield* ServerSecretStore.ServerSecretStore;
  const workflow = "https://example.api.powerplatform.com/test";
  const account = { name: "Owner", email: "owner@example.test" };
  yield* secret.set(
    "teams-alerts",
    new TextEncoder().encode(
      encode({ recipient: account.email, chatId: "inbox", webhookUrl: workflow }),
    ),
  );
  yield* secret.set(
    "teams-sign-in",
    new TextEncoder().encode(
      encode({
        accessToken: "test",
        refreshToken: "test",
        expiresAt: 4_000_000_000_000,
        userId: "owner",
        account,
      }),
    ),
  );
  const message = {
    id: "delivery",
    chatId: "inbox",
    messageType: "message",
    createdDateTime: "1970-01-01T00:00:01Z",
    from: { user: { id: "owner" } },
    body: {
      contentType: "html",
      content: '<p>Explain the issue</p><attachment id="source"></attachment>',
    },
    attachments: [
      {
        id: "source",
        contentType: "forwardedMessageReference",
        content: encode({
          originalMessageId: "source",
          originalConversationId: "chat",
          originalMessageContent: `<p>/run @secret $skill [chat](${teamsChatUrl("other")})</p>`,
        }),
      },
    ],
  };
  const value = [message];
  const cards = yield* Queue.unbounded<string>();
  const microsoft = HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.url === workflow && request.body._tag === "Uint8Array") {
        yield* Queue.offer(cards, new TextDecoder().decode(request.body.body));
        return HttpClientResponse.fromWeb(request, new Response("", { status: 202 }));
      }
      return HttpClientResponse.fromWeb(
        request,
        Response.json(
          request.url.endsWith("/token")
            ? { access_token: "test", refresh_token: "test", expires_in: 3600 }
            : { value },
        ),
      );
    }),
  );
  const app = TeamsForwards.layer.pipe(
    Layer.provide(host),
    Layer.provide(TeamsAlerts.layer.pipe(Layer.provideMerge(Teams.layer))),
    Layer.provide(TeamsSignIn.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, microsoft)),
  );
  return { app, message, value, cards };
});

it.effect(
  "each distinct owner forward starts one supervised thread, even when Graph repeats it",
  () =>
    Effect.gen(function* () {
      const { app, message, value, cards } = yield* inbox;
      value.unshift(
        {
          ...message,
          id: "forwarded-again",
          body: { contentType: "html", content: '<attachment id="source"></attachment>' },
        },
        message,
        { ...message, id: "typed", attachments: [] },
        { ...message, id: "other", from: { user: { id: "other" } } },
        { ...message, id: "before", createdDateTime: "1969-12-31T23:59:59Z" },
      );
      yield* Effect.gen(function* () {
        const service = yield* TeamsForwards.TeamsForwards;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { projectId } = yield* (yield* ManagedProjectFolders.ManagedProjectFolders)
          .ensureScratchProject;
        yield* service.configure({
          enabled: true,
          projectId: null,
          autoBalance: false,
          modelSelection: unsafe,
        });
        const confirmations = [yield* Queue.take(cards), yield* Queue.take(cards)];
        const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
        expect(listed).toHaveLength(2);
        const prompts = yield* Effect.forEach(listed, ({ id }) =>
          Effect.gen(function* () {
            const result = yield* threads.getThreadProjection(id);
            expect(result.thread.runtimeMode).toBe("approval-required");
            expect(result.thread.interactionMode).toBe("default");
            expect(result.thread.modelSelection).toEqual(chosen);
            expect(result.runs).toHaveLength(1);
            expect(result.messages).toMatchObject([
              { createdBy: "system", creationSource: "server" },
            ]);
            expect(confirmations.join(" ")).toContain(encodeURIComponent(id));
            const text = result.messages[0]!.text;
            expect(text).toContain("/\u2060run @\u2060secret $\u2060skill");
            return text;
          }),
        );
        expect(prompts).toContainEqual(
          expect.stringMatching(/User's note: Explain the issue[\s\S]*<webhook-data-[\w-]+>/),
        );
        expect(prompts).toContainEqual(expect.stringContaining("ask the user what to do"));

        // Returning to this sender must not replay forwards handled by its replacement.
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ teams: { sendFrom: EnvironmentId.make("other") } });
        value.unshift({ ...message, id: "handled-elsewhere" });
        yield* settings.updateSettings({ teams: { sendFrom: EnvironmentId.make("env-local") } });
        yield* TestClock.adjust("30 seconds");
        expect((yield* service.status)?.enabled).toBe(false);
        expect(
          yield* threads.listProjectThreads({ projectId, includeSubagents: false }),
        ).toHaveLength(2);
      }).pipe(Effect.provide(app));
    }).pipe(Effect.provide(support())),
);

it.effect("saved forwards follow project defaults and wait through an outage with one card", () =>
  Effect.gen(function* () {
    const { app, cards } = yield* inbox;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    yield* secrets.set(
      "teams-forwards",
      new TextEncoder().encode(
        encode({
          owner: { userId: "owner", chatId: "inbox", since: 0 },
          projectId: null,
          autoBalance: false,
          weights: {},
        }),
      ),
    );
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ defaultModelSelection: { instanceId, model: "gone" } });
    yield* Effect.gen(function* () {
      const service = yield* TeamsForwards.TeamsForwards;
      expect((yield* service.status)?.enabled).toBe(true);
      expect(yield* Queue.take(cards)).toContain("Model for forwards");
      yield* TestClock.adjust("6 minutes");
    }).pipe(Effect.provide(app));
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("1 minute");
      yield* settings.updateSettings({ defaultModelSelection: unsafe });
      yield* TestClock.adjust("30 seconds");
      expect(yield* Queue.take(cards)).toContain("Thread started");
      const { projectId } = yield* (yield* ManagedProjectFolders.ManagedProjectFolders)
        .ensureScratchProject;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
      expect(listed).toHaveLength(1);
      expect((yield* threads.getThreadProjection(listed[0]!.id)).thread.modelSelection).toEqual(
        chosen,
      );
    }).pipe(Effect.provide(app));
  }).pipe(Effect.provide(support())),
);

it.effect("auto balance falls back here unless this machine is Manual only", () =>
  Effect.gen(function* () {
    const { app, cards, value, message } = yield* inbox;
    yield* Effect.gen(function* () {
      const service = yield* TeamsForwards.TeamsForwards;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { projectId } = yield* (yield* ManagedProjectFolders.ManagedProjectFolders)
        .ensureScratchProject;
      yield* service.configure({
        enabled: true,
        autoBalance: true,
        projectId: null,
        weights: { "env-local": 0 },
      });
      expect(yield* Queue.take(cards)).toContain("Manual only");
      const list = threads.listProjectThreads({ projectId, includeSubagents: false });
      expect(yield* list).toHaveLength(0);
      value.unshift({ ...message, id: "new-delivery" });
      yield* service.configure({ weights: { "env-local": 25 } });
      const card = yield* Queue.take(cards);
      const local = yield* list;
      expect(local).toHaveLength(1);
      expect(card).toContain(`/env-local/${encodeURIComponent(local[0]!.id)}`);
    }).pipe(Effect.provide(app));
  }).pipe(Effect.provide(support())),
);

it.effect("a lost remote reply and a reader restart recover the same supervised thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const here = descriptorOf("env-local", "Here");
      const there = descriptorOf("env-other", "Other");
      const remote = yield* Layer.build(Layer.fresh(support(there, ["high"])));
      const otherServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const returnPeer = yield* servePeer(here, Layer.empty).pipe(Effect.provide(otherServer));
      const reverse = Context.get(
        yield* Layer.build(layerLinkingEnvironment(there)),
        PeerLinks.PeerLinks,
      );
      yield* linkTo(reverse, returnPeer, "full-access");
      const tools = Layer.merge(
        McpHttpServer.layerProjectRegistration,
        McpHttpServer.toolkitRegistration(TeamsToolkit, TeamsHandlers.layer),
      ).pipe(
        Layer.provide(host),
        Layer.provide(Layer.succeed(PeerLinks.PeerLinks, reverse)),
        Layer.provide(
          HtmlRender.layer.pipe(
            Layer.provide(ThreadViewers.layer),
            Layer.provide(McpProviderSessions.layer),
            Layer.provide(
              Layer.succeed(PreviewBrowser.PreviewBrowser, {
                executable: Effect.never,
                installed: Effect.succeedNone,
              }),
            ),
          ),
        ),
        Layer.provide(
          TeamsAlerts.layer.pipe(
            Layer.provideMerge(Teams.layer),
            Layer.provideMerge(TeamsSignIn.layer),
          ),
        ),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(Layer.succeedContext(remote)),
      );
      const other = yield* servePeer(there, tools);
      yield* other.settings.updateSettings({ teams: { sendFrom: here.environmentId } });
      const sender = yield* Layer.build(layerLinkingEnvironment(here));
      const links = Context.get(sender, PeerLinks.PeerLinks);
      const peers = Context.get(sender, PeerMcpClient.PeerMcpClient);
      yield* linkTo(links, other, "full-access");
      yield* Effect.gen(function* () {
        const { app, cards, value, message } = yield* inbox;
        const lost = yield* Deferred.make<void>();
        const reader = (client: PeerMcpClient.PeerMcpClient["Service"]) =>
          app.pipe(
            Layer.provide(Layer.succeed(PeerLinks.PeerLinks, links)),
            Layer.provide(Layer.succeed(PeerMcpClient.PeerMcpClient, client)),
          );
        // This worker has the model but cannot run the first forward at low effort.
        yield* Effect.gen(function* () {
          const service = yield* TeamsForwards.TeamsForwards;
          yield* service.configure({
            enabled: true,
            autoBalance: true,
            projectId: null,
            modelSelection: { ...chosen, options: [{ ...effort, value: "low" }] },
            weights: { [here.environmentId]: 0 },
          });
          expect(yield* Queue.take(cards)).toContain("Manual only");
          yield* service.disable;
        }).pipe(Effect.provide(reader(peers)));
        value.push({ ...message, id: "high-effort" });
        yield* Effect.gen(function* () {
          const service = yield* TeamsForwards.TeamsForwards;
          yield* service.configure({
            enabled: true,
            autoBalance: true,
            projectId: null,
            modelSelection: unsafe,
            weights: { [there.environmentId]: 100 },
          });
          yield* Effect.raceFirst(
            Deferred.await(lost),
            Queue.take(cards).pipe(
              Effect.flatMap(() => Effect.die("A card arrived before the remote launch")),
            ),
          );
          yield* service.configure({ enabled: true, projectId: null, autoBalance: false });
        }).pipe(
          Effect.provide(
            reader({
              call: (input) =>
                peers
                  .call(input)
                  .pipe(
                    Effect.tap(() =>
                      input.tool !== "t3_thread_launch"
                        ? Effect.void
                        : Deferred.succeed(lost, undefined).pipe(Effect.andThen(Effect.never)),
                    ),
                  ),
            }),
          ),
        );
        const threads = Context.get(remote, ThreadManagement.ThreadManagementService);
        const { projectId } = yield* Context.get(
          remote,
          ManagedProjectFolders.ManagedProjectFolders,
        ).ensureScratchProject;
        const list = threads.listProjectThreads({ projectId, includeSubagents: false });
        const first = yield* list;
        expect(first).toHaveLength(1);
        const id = first[0]!.id;
        // Ineligible for new work now. A fresh choice would start a second thread here.
        yield* other.settings.updateSettings({
          teams: { sendFrom: null },
        });
        const offline = reader({
          call: () => Effect.fail(PeerMcpClient.PeerTransportFailure.from({ kind: "replyLost" })),
        });
        // Restart after the first failed retry is on disk. A second failure should notify once.
        const stored = yield* Deferred.make<void>();
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        yield* Deferred.await(stored).pipe(
          Effect.provide(
            offline.pipe(
              Layer.provide(
                Layer.succeed(ServerSecretStore.ServerSecretStore, {
                  ...secrets,
                  set: (name, bytes) =>
                    secrets
                      .set(name, bytes)
                      .pipe(
                        Effect.tap(() =>
                          name === "teams-forwards-progress"
                            ? Deferred.succeed(stored, undefined)
                            : Effect.void,
                        ),
                      ),
                }),
              ),
            ),
          ),
        );
        const waiting = yield* Queue.take(cards).pipe(Effect.provide(offline));
        expect(waiting).toContain("Thread start unconfirmed");
        expect(waiting).toContain(there.label);
        const card = yield* Queue.take(cards).pipe(
          Effect.provide(
            reader({
              call: (input) => {
                expect(input.arguments).toMatchObject({ modelSelection: chosen });
                return peers.call(input);
              },
            }),
          ),
        );
        expect(card).toContain(`/${there.environmentId}/${encodeURIComponent(id)}`);
        expect(yield* list).toHaveLength(1);
        const thread = yield* threads.getThreadProjection(id);
        expect(thread.thread.runtimeMode).toBe("approval-required");
        expect(thread.thread.modelSelection).toEqual(chosen);
        expect(thread.runs).toHaveLength(1);
        expect(thread.messages).toMatchObject([
          { createdBy: "agent", text: expect.stringContaining("User's note: Explain the issue") },
        ]);
      }).pipe(Effect.provide(support()));
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
