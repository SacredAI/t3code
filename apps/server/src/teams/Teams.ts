import { TeamsChat, TeamsError } from "@t3tools/contracts/teams";
import { searchTeamsChats } from "@t3tools/shared/teamsChats";
import { teamsMessageHtml } from "@t3tools/shared/teamsMessage";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as TeamsSignIn from "./TeamsSignIn.ts";

const GRAPH = "https://graph.microsoft.com/v1.0";
const REQUEST_TIMEOUT = Duration.seconds(20);
// Graph pages chats by 50, most recent first; older chats than these are not found by name.
const CHAT_PAGES = 4;
const CHATS_RETURNED = 20;
// Tagging a chat searches as the user types, and Graph takes seconds to list them.
const CHATS_FRESH_FOR = Duration.minutes(1);

const GraphChat = Schema.Struct({
  id: Schema.String,
  // Graph adds types over time and answers `unknownFutureValue` for them.
  chatType: Schema.String,
  topic: Schema.NullOr(Schema.String),
  members: Schema.Array(
    Schema.Struct({
      displayName: Schema.optional(Schema.NullOr(Schema.String)),
      userId: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const GraphChatPage = Schema.Struct({
  value: Schema.Array(GraphChat),
  "@odata.nextLink": Schema.optional(Schema.String),
});
const GraphMessage = Schema.Struct({ id: Schema.String });

const isChatType = Schema.is(TeamsChat.fields.type);

const chatOf = (chat: typeof GraphChat.Type, userId: string): TeamsChat | undefined => {
  if (!isChatType(chat.chatType)) return undefined;
  const members = chat.members
    .filter((member) => member.userId !== userId)
    .flatMap(({ displayName }) => (displayName ? [displayName] : []));
  return {
    id: chat.id,
    type: chat.chatType,
    name: chat.topic || members.join(", ") || "Unnamed chat",
    members,
  };
};

const unreachable = (cause: unknown) =>
  new TeamsError({ reason: "unreachable", detail: "Could not reach Microsoft Teams.", cause });

const refused = (status: number, retryAfter: string | undefined) =>
  new TeamsError({
    reason: status === 401 ? "signed-out" : "refused",
    detail:
      status === 401
        ? "Microsoft no longer accepts this machine's Teams sign-in. Sign in again under Settings → Tools."
        : status === 403
          ? "Microsoft Teams refused access. The user may have left the chat, or their organization blocks this."
          : status === 404
            ? "Microsoft Teams has no such chat."
            : status === 429
              ? `Microsoft Teams is limiting requests. Try again in ${retryAfter ?? "a few"} seconds.`
              : `Microsoft Teams answered HTTP ${status}.`,
  });

const unknownOutcome = (cause: unknown) =>
  new TeamsError({
    reason: "unknown-outcome",
    detail:
      "Microsoft Teams did not confirm the message, so it may have been sent. Check the chat before sending it again.",
    cause,
  });

/** The signed-in user's Teams chats on this environment, and messages sent to them as that user. */
export class Teams extends Context.Service<
  Teams,
  {
    /** Recent chats, newest first; with a `query`, those `searchTeamsChats` finds among them. */
    readonly chats: (query: string) => Effect.Effect<ReadonlyArray<TeamsChat>, TeamsError>;
    readonly chat: (chatId: string) => Effect.Effect<TeamsChat, TeamsError>;
    /**
     * Sends Markdown once, labelled as written by the user's AI assistant. Whoever calls it has the
     * user's approval of `message`.
     */
    readonly send: (input: {
      readonly chatId: string;
      readonly message: string;
    }) => Effect.Effect<{ readonly messageId: string }, TeamsError>;
  }
>()("t3/teams/Teams") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const signIn = yield* TeamsSignIn.TeamsSignIn;

  const read = Effect.fn("Teams.read")(function* <S extends Schema.Top>(
    accessToken: string,
    url: string,
    schema: S,
  ) {
    const response = yield* httpClient
      .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(accessToken)))
      .pipe(Effect.timeout(REQUEST_TIMEOUT), Effect.mapError(unreachable));
    if (response.status !== 200) {
      return yield* refused(response.status, response.headers["retry-after"]);
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(unreachable),
    );
  });

  const listRecent = Effect.fn("Teams.listRecent")(function* (userId: string) {
    const { accessToken } = yield* signIn.access;
    const chats: Array<TeamsChat> = [];
    let url: string | undefined =
      `${GRAPH}/me/chats?$expand=members&$top=50&$orderby=lastMessagePreview/createdDateTime%20desc`;
    for (let page = 0; page < CHAT_PAGES && url !== undefined; page += 1) {
      const answer: typeof GraphChatPage.Type = yield* read(accessToken, url, GraphChatPage);
      for (const graphChat of answer.value) {
        const chat = chatOf(graphChat, userId);
        if (chat !== undefined) chats.push(chat);
      }
      const next: string | undefined = answer["@odata.nextLink"];
      // The token goes only to Graph, whatever a page names as its next one.
      url = next?.startsWith(`${GRAPH}/`) ? next : undefined;
    }
    return chats;
  });
  // Keyed by user, so signing in as someone else never shows the last one's chats.
  const recent = yield* Cache.makeWith(listRecent, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? CHATS_FRESH_FOR : Duration.zero),
  });

  return Teams.of({
    chats: Effect.fn("Teams.chats")(function* (query) {
      const { userId } = yield* signIn.access;
      return searchTeamsChats(yield* Cache.get(recent, userId), query).slice(0, CHATS_RETURNED);
    }),
    chat: Effect.fn("Teams.chat")(function* (chatId) {
      const { accessToken, userId } = yield* signIn.access;
      const chat = chatOf(
        yield* read(
          accessToken,
          `${GRAPH}/chats/${encodeURIComponent(chatId)}?$expand=members`,
          GraphChat,
        ),
        userId,
      );
      return yield* chat === undefined
        ? new TeamsError({ reason: "refused", detail: "T3 Code cannot send to this kind of chat." })
        : Effect.succeed(chat);
    }),
    send: Effect.fn("Teams.send")(function* ({ chatId, message }) {
      const { accessToken, account } = yield* signIn.access;
      const [firstName = account.name] = account.name.split(" ");
      // Never retried: Graph has no idempotency key, so a second try could send it twice.
      const response = yield* httpClient
        .execute(
          HttpClientRequest.post(`${GRAPH}/chats/${encodeURIComponent(chatId)}/messages`).pipe(
            HttpClientRequest.bearerToken(accessToken),
            HttpClientRequest.bodyJsonUnsafe({
              body: { contentType: "html", content: teamsMessageHtml(message, firstName) },
            }),
          ),
        )
        .pipe(Effect.timeout(REQUEST_TIMEOUT), Effect.mapError(unknownOutcome));
      if (response.status >= 500) return yield* unknownOutcome(`HTTP ${response.status}`);
      if (response.status !== 201) {
        return yield* refused(response.status, response.headers["retry-after"]);
      }
      const { id } = yield* HttpClientResponse.schemaBodyJson(GraphMessage)(response).pipe(
        Effect.mapError(unknownOutcome),
      );
      return { messageId: id };
    }),
  });
});

export const layer = Layer.effect(Teams, make);
