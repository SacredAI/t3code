import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { teamsChatUrl } from "@t3tools/shared/teamsChats";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Teams from "./Teams.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import * as TeamsForwards from "./TeamsForwards.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const support = McpToolkitSupport.makeMcpTestBaseLayer({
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
      models: [{ slug: "test", name: "Test", isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    },
  ]),
});

it.effect(
  "each distinct owner forward starts one supervised thread, even when Graph repeats it",
  () =>
    Effect.gen(function* () {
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
      const value = [
        {
          ...message,
          id: "forwarded-again",
          body: { contentType: "html", content: '<attachment id="source"></attachment>' },
        },
        message,
        message,
        { ...message, id: "typed", attachments: [] },
        { ...message, id: "other", from: { user: { id: "other" } } },
        { ...message, id: "before", createdDateTime: "1969-12-31T23:59:59Z" },
      ];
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
        Layer.provide(TeamsAlerts.layer.pipe(Layer.provideMerge(Teams.layer))),
        Layer.provide(TeamsSignIn.layer),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, microsoft)),
      );
      yield* Effect.gen(function* () {
        const service = yield* TeamsForwards.TeamsForwards;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { projectId } = yield* (yield* ManagedProjectFolders.ManagedProjectFolders)
          .ensureScratchProject;
        yield* service.configure({ enabled: true, projectId: null });
        const confirmations = [yield* Queue.take(cards), yield* Queue.take(cards)];
        const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
        expect(listed).toHaveLength(2);
        const prompts = yield* Effect.forEach(listed, ({ id }) =>
          Effect.gen(function* () {
            const result = yield* threads.getThreadProjection(id);
            expect(result.thread.runtimeMode).toBe("approval-required");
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
    }).pipe(Effect.provide(support)),
);
