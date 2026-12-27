import {
  TeamsChat,
  TeamsError,
  type TeamsChannelsResult,
  type TeamsGraphPage,
  TeamsMessage,
  type TeamsMessagesResult,
  type TeamsOutgoingMessage,
  type TeamsPicture,
  type TeamsRecipient,
  type TeamsSentMessage,
} from "@t3tools/contracts/teams";
import { searchTeamsChats, teamsWordsIn } from "@t3tools/shared/teamsChats";
import { teamsMessageBody } from "@t3tools/shared/teamsMessage";
import { teamsMessageText } from "@t3tools/shared/teamsMessageText";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as TeamsSignIn from "./TeamsSignIn.ts";

const GRAPH = "https://graph.microsoft.com/v1.0";
const REQUEST_TIMEOUT = Duration.seconds(20);
// Pictures go up with the message.
const SEND_TIMEOUT = Duration.seconds(60);
// Graph pages chats and messages by 50, most recent first.
const PAGE_SIZE = 50;
// Older chats than these are not found by name.
const CHAT_PAGES = 4;
const MESSAGE_PAGES = 4;
const CHATS_RETURNED = 20;
// Graph takes up to ten seconds to list them.
const CHATS_FRESH_FOR = Duration.minutes(1);
const READ_CONCURRENCY = 5;
// A long history meets Graph's limit on the way, which says how long to wait.
const THROTTLE_WAITS = 3;
const THROTTLE_SECONDS = 30;
const MESSAGE_TEXT_LENGTH = 4_000;
/** The user's chat with themselves. Graph names no members for it. */
const NOTES_CHAT_ID = "48:notes";

const Nullable = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const GraphMember = Schema.Struct({
  displayName: Nullable(Schema.String),
  email: Nullable(Schema.String),
  userId: Nullable(Schema.String),
});
const GraphChat = Schema.Struct({
  id: Schema.String,
  // Graph adds types over time and answers `unknownFutureValue` for them.
  chatType: Schema.String,
  topic: Nullable(Schema.String),
  members: Schema.optional(Schema.Array(GraphMember)),
  // Not `lastUpdatedDateTime`, which only follows the chat's name and members.
  lastMessagePreview: Nullable(Schema.Struct({ createdDateTime: Nullable(Schema.String) })),
});
const GraphMessage = Schema.Struct({
  chatId: Nullable(Schema.String),
  id: Schema.String,
  messageType: Schema.optional(Schema.String),
  createdDateTime: Schema.String,
  deletedDateTime: Nullable(Schema.String),
  lastEditedDateTime: Nullable(Schema.String),
  subject: Nullable(Schema.String),
  importance: Nullable(Schema.String),
  from: Nullable(
    Schema.Struct({
      user: Nullable(
        Schema.Struct({ id: Nullable(Schema.String), displayName: Nullable(Schema.String) }),
      ),
      application: Nullable(Schema.Struct({ displayName: Nullable(Schema.String) })),
    }),
  ),
  body: Schema.Struct({ contentType: Schema.String, content: Nullable(Schema.String) }),
  attachments: Nullable(
    Schema.Array(
      Schema.Struct({
        id: Nullable(Schema.String),
        contentType: Nullable(Schema.String),
        content: Nullable(Schema.String),
        name: Nullable(Schema.String),
      }),
    ),
  ),
});
export type GraphMessage = typeof GraphMessage.Type;
const GraphNamed = Schema.Struct({ id: Schema.String, displayName: Nullable(Schema.String) });
const DriveItem = Schema.Struct({ id: Schema.String });
const DriveLink = Schema.Struct({
  link: Schema.Struct({
    type: Schema.Literal("view"),
    scope: Schema.Literal("organization"),
    webUrl: Schema.String.check(Schema.isPattern(/^https:\/\/[^\s]+$/)),
  }),
});
const GraphSent = Schema.Struct({ id: Schema.String, webUrl: Nullable(Schema.String) });

const decodeNextLink = Schema.decodeUnknownOption(
  Schema.Struct({ "@odata.nextLink": Schema.String }),
);

const isChatType = Schema.is(TeamsChat.fields.type);

const chatOf = (
  { id, chatType, topic, lastMessagePreview, members: everyone = [] }: typeof GraphChat.Type,
  userId: string,
): TeamsChat | undefined => {
  if (!isChatType(chatType)) return undefined;
  const members = everyone
    .filter((member) => member.userId !== userId)
    .flatMap(({ displayName, email }) => {
      const name = displayName || email;
      return name ? [{ name, ...(email ? { email } : {}) }] : [];
    });
  const lastMessageAt = lastMessagePreview?.createdDateTime;
  return {
    id,
    type: chatType,
    name: topic || members.map(({ name }) => name).join(", ") || "Unnamed chat",
    members,
    ...(lastMessageAt ? { lastMessageAt } : {}),
  };
};

/** A person's message. Notes that someone joined or left, and deleted messages, are not one. */
const messageOf = (message: GraphMessage): TeamsMessage | undefined => {
  if ((message.messageType ?? "message") !== "message" || message.deletedDateTime) return undefined;
  const { from, subject, importance, body, attachments } = message;
  const { text, images } =
    body.contentType === "html"
      ? teamsMessageText(body.content ?? "", attachments ?? [])
      : { text: body.content ?? "", images: [] };
  const name = from?.user?.displayName ?? from?.application?.displayName;
  return {
    id: message.id,
    ...(name ? { from: name } : {}),
    sentAt: message.createdDateTime,
    ...(message.lastEditedDateTime ? { editedAt: message.lastEditedDateTime } : {}),
    ...(subject ? { subject } : {}),
    ...(importance && importance !== "normal" ? { importance } : {}),
    text:
      text.length > MESSAGE_TEXT_LENGTH
        ? `${text.slice(0, MESSAGE_TEXT_LENGTH).toWellFormed()}… [cut]`
        : text,
    ...(images.length > 0 ? { images } : {}),
  };
};

const sameMessage = Schema.toEquivalence(TeamsMessage);

const unreachable = (cause: unknown) =>
  new TeamsError({ reason: "unreachable", detail: "Could not reach Microsoft Teams.", cause });

const refused = (status: number, retryAfter: string | undefined) =>
  new TeamsError({
    reason: status === 401 ? "signed-out" : "refused",
    detail:
      status === 401
        ? "Microsoft no longer accepts this machine's Teams sign-in. Sign in again under Settings → Tools."
        : status === 403
          ? "Microsoft Teams refused access. The user may have left the chat, their organization may block this, or they may need to sign in again under Settings → Tools."
          : status === 404
            ? "Microsoft Teams has no such chat, channel or message."
            : status === 413
              ? "Microsoft Teams says the message is too large. Use fewer or smaller pictures."
              : status === 429
                ? `Microsoft Teams is limiting requests. Try again in ${retryAfter ?? "a few"} seconds.`
                : `Microsoft Teams answered HTTP ${status}.`,
  });

const channelsNotApproved = (cause: TeamsError) =>
  new TeamsError({
    reason: "refused",
    detail:
      "Microsoft Teams refused to show this channel's messages. An administrator has to approve ChannelMessage.Read.All for Microsoft Graph Command Line Tools first, or the user is not in the channel.",
    cause,
  });

const unknownOutcome = (cause: unknown) =>
  new TeamsError({
    reason: "unknown-outcome",
    detail:
      "Microsoft Teams did not confirm the message, so it may have been sent. Check the chat before sending it again.",
    cause,
  });

// The sign-in can carry the user's mail and files too, which these paths must not lead to: a
// member's `user`, a team's `group` and a channel's `filesFolder` do.
const GRAPH_MESSAGES = "messages(?:/.+)?|(?:members|tabs|pinnedMessages)(?:/[^/]+)?";
const GRAPH_TEAMS_PATHS = [
  "/me/presence",
  `/(?:me/)?chats(?:/[^/]+(?:/(?:${GRAPH_MESSAGES}))?)?`,
  "/me/joinedTeams",
  "/teams/[^/]+(?:/(?:members|tags)(?:/[^/]+)?)?",
  `/teams/[^/]+/primaryChannel(?:/(?:${GRAPH_MESSAGES}))?`,
  `/teams/[^/]+/(?:channels|allChannels)(?:/[^/]+(?:/(?:${GRAPH_MESSAGES}))?)?`,
].map((path) => new RegExp(`^/v1\\.0${path}$`, "i"));
const GRAPH_EXPANDS = /^(?:(?:members|lastMessagePreview|replies|message|teamsApp)(?:,|$))+$/i;

/** The Graph address a caller's path names, if all it can reach is Teams. */
export const teamsGraphUrl = (path: string): string | undefined => {
  const url = URL.parse(
    path.startsWith(`${GRAPH}/`) ? path : `${GRAPH}/${path.replace(/^\/(?:v1\.0\/)?/, "")}`,
  );
  if (url === null || !url.href.startsWith(`${GRAPH}/`)) return undefined;
  const expands = [...url.searchParams].flatMap(([name, value]) =>
    // Graph takes its parameters without the `$` too.
    /^\$?expand$/i.test(name.trim()) ? [value] : [],
  );
  return GRAPH_TEAMS_PATHS.some((allowed) => allowed.test(url.pathname)) &&
    !/%2f|%5c|%25/i.test(url.pathname) &&
    expands.every((value) => GRAPH_EXPANDS.test(value))
    ? url.href
    : undefined;
};

const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** Where messages are read: a chat, or a channel of a team. */
export type TeamsPlace =
  | { readonly chatId: string }
  | { readonly teamId: string; readonly channelId: string };

const placePath = (place: TeamsPlace) =>
  "chatId" in place
    ? `/chats/${encodeURIComponent(place.chatId)}`
    : `/teams/${encodeURIComponent(place.teamId)}/channels/${encodeURIComponent(place.channelId)}`;

export interface TeamsMessagesQuery {
  /** Every chat with recent messages when absent. */
  readonly place?: TeamsPlace | undefined;
  /** Words a message or its sender's name must hold. */
  readonly query?: string | undefined;
  readonly since?: DateTime.Utc | undefined;
  readonly limit: number;
}

/** The signed-in user's Microsoft Teams, on this environment. */
export class Teams extends Context.Service<
  Teams,
  {
    /**
     * Recent chats, newest first; with a `query`, those `searchTeamsChats` finds among them, or for
     * an email address the one-on-one chat with that person, however old.
     */
    readonly chats: (query: string) => Effect.Effect<ReadonlyArray<TeamsChat>, TeamsError>;
    /**
     * `chats` for a picker that searches as the user types: it answers from the last list, however
     * old, and reads a new one behind it. Only the first call waits for Graph.
     */
    readonly knownChats: (query: string) => Effect.Effect<ReadonlyArray<TeamsChat>, TeamsError>;
    /** A chat with everyone in it and the original message for a reply. */
    readonly recipient: (
      chatId: string,
      replyToMessageId?: string,
    ) => Effect.Effect<TeamsRecipient, TeamsError>;
    readonly channels: (query: string) => Effect.Effect<TeamsChannelsResult, TeamsError>;
    readonly messages: (
      query: TeamsMessagesQuery,
    ) => Effect.Effect<TeamsMessagesResult, TeamsError>;
    readonly picture: (
      place: TeamsPlace,
      messageId: string,
      imageId: string,
    ) => Effect.Effect<TeamsPicture, TeamsError>;
    readonly forwardMessages: (
      chatId: string,
      since: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<GraphMessage>, TeamsError>;
    /** The chat an app sent a card holding `text` to since then, if Graph shows it yet. */
    readonly chatWithCard: (
      text: string,
      since: DateTime.Utc,
    ) => Effect.Effect<string | undefined, TeamsError>;
    /** The JSON of each card an app sent to a chat since then, newest first. */
    readonly appCards: (
      chatId: string,
      since: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<string>, TeamsError>;
    /** One page of a Graph path about Teams, as Graph answers it. */
    readonly graph: (path: string) => Effect.Effect<TeamsGraphPage, TeamsError>;
    /**
     * Sends or edits a message once, labelled as written by the user's AI assistant. Whoever calls
     * it has the user's go-ahead for `message`.
     */
    readonly send: (
      message: TeamsOutgoingMessage,
      videos?: ReadonlyArray<Uint8Array>,
    ) => Effect.Effect<TeamsSentMessage, TeamsError>;
  }
>()("t3/teams/Teams") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const signIn = yield* TeamsSignIn.TeamsSignIn;
  const scope = yield* Effect.scope;

  const get = Effect.fn("Teams.get")(function* (url: string) {
    for (let waits = 0; ; waits += 1) {
      const { accessToken } = yield* signIn.access;
      const response = yield* httpClient
        .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(accessToken)))
        .pipe(Effect.timeout(REQUEST_TIMEOUT), Effect.mapError(unreachable));
      if (response.status === 200) return response;
      const retryAfter = response.headers["retry-after"];
      const seconds = Number(retryAfter);
      if (response.status !== 429 || waits === THROTTLE_WAITS || !(seconds <= THROTTLE_SECONDS)) {
        return yield* refused(response.status, retryAfter);
      }
      yield* Effect.sleep(Duration.seconds(seconds));
    }
  });

  const read = Effect.fn("Teams.read")(function* <S extends Schema.Top>(path: string, schema: S) {
    return yield* HttpClientResponse.schemaBodyJson(schema)(yield* get(`${GRAPH}${path}`)).pipe(
      Effect.mapError(unreachable),
    );
  });

  /** The items of a list, page after page until `done` or `maxPages`, and whether any are left. */
  const readPages = Effect.fn("Teams.readPages")(function* <S extends Schema.Top>(
    path: string,
    item: S,
    maxPages: number | "all",
    done: (items: ReadonlyArray<S["Type"]>) => boolean = () => false,
  ) {
    const Page = Schema.Struct({
      value: Schema.Array(item),
      "@odata.nextLink": Schema.optional(Schema.String),
    });
    const items: Array<S["Type"]> = [];
    let next: string | undefined = path;
    for (
      let page = 0;
      (maxPages === "all" || page < maxPages) && next !== undefined && !done(items);
      page += 1
    ) {
      // Catching up a chat can take many pages. Graph allows one read per chat per second.
      if (maxPages === "all" && page > 0) yield* Effect.sleep(Duration.seconds(1));
      const answer: typeof Page.Type = yield* read(next, Page);
      items.push(...answer.value);
      const link: string | undefined = answer["@odata.nextLink"];
      // The token goes only to Graph, whatever a page names as its next one.
      if (link !== undefined && !link.startsWith(`${GRAPH}/`)) {
        return yield* new TeamsError({
          reason: "refused",
          detail: "Microsoft Teams returned an invalid next page.",
        });
      }
      next = link?.slice(GRAPH.length);
    }
    return { items, more: next !== undefined };
  });

  const listChats = Effect.fn("Teams.listChats")(function* (userId: string, maxPages: number) {
    const { items, more } = yield* readPages(
      `/me/chats?$expand=members,lastMessagePreview&$top=${PAGE_SIZE}&$orderby=lastMessagePreview/createdDateTime%20desc`,
      GraphChat,
      maxPages,
    );
    return { chats: items.flatMap((chat) => chatOf(chat, userId) ?? []), more };
  });
  // Both name their user, so signing in as someone else never shows the last one's chats.
  const known = yield* Ref.make<
    { readonly userId: string; readonly chats: ReadonlyArray<TeamsChat> } | undefined
  >(undefined);
  const recent = yield* Cache.makeWith(
    (userId: string) =>
      listChats(userId, CHAT_PAGES).pipe(
        Effect.map(({ chats }) => chats),
        Effect.tap((chats) => Ref.set(known, { userId, chats })),
        Effect.tapError((error) => Effect.logWarning("Could not list Teams chats", error)),
      ),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? CHATS_FRESH_FOR : Duration.zero),
    },
  );

  const chatWith = Effect.fn("Teams.chatWith")(function* (email: string, userId: string) {
    const filter = `chatType eq 'oneOnOne' and members/any(m:m/microsoft.graph.aadUserConversationMember/email eq '${email.replaceAll("'", "''")}')`;
    const { items } = yield* readPages(
      `/me/chats?$filter=${encodeURIComponent(filter)}&$expand=members,lastMessagePreview&$top=${PAGE_SIZE}`,
      GraphChat,
      // Graph can answer an empty page before the one with the chat.
      CHAT_PAGES,
      (found) => found.length > 0,
    );
    return items.flatMap((chat) => chatOf(chat, userId) ?? []);
  });

  const findChats = Effect.fn("Teams.findChats")(function* (
    chats: ReadonlyArray<TeamsChat>,
    query: string,
    userId: string,
  ) {
    const found = searchTeamsChats(chats, query).slice(0, CHATS_RETURNED);
    const email = query.trim();
    return EMAIL.test(email) && !found.some(({ type }) => type === "oneOnOne")
      ? [...(yield* chatWith(email, userId)), ...found]
      : found;
  });

  const driveRequest = Effect.fn("Teams.driveRequest")(function* <S extends Schema.Top>(
    request: HttpClientRequest.HttpClientRequest,
    responseSchema: S,
    operation: string,
  ) {
    const { accessToken } = yield* signIn.access;
    const failed = (detail: string, cause?: unknown) =>
      new TeamsError({
        reason: "refused",
        detail: `OneDrive did not confirm ${operation}. ${detail} No Teams message was sent.`,
        cause,
      });
    const response = yield* httpClient
      .execute(request.pipe(HttpClientRequest.bearerToken(accessToken)))
      .pipe(
        Effect.timeout(SEND_TIMEOUT),
        Effect.mapError((cause) =>
          failed("Check Microsoft Teams Chat Files before trying again.", cause),
        ),
      );
    if (response.status !== 200 && response.status !== 201) {
      return yield* failed(
        response.status === 401 || response.status === 403
          ? "Sign in to Teams again for Files.ReadWrite. Your organisation must allow view links."
          : `Microsoft returned HTTP ${response.status}.`,
      );
    }
    return yield* HttpClientResponse.schemaBodyJson(responseSchema)(response).pipe(
      Effect.mapError((cause) => failed("Check the file and its sharing settings.", cause)),
    );
  });

  const publishVideo = Effect.fn("Teams.publishVideo")(function* (
    video: NonNullable<TeamsOutgoingMessage["videos"]>[number],
    bytes: Uint8Array,
  ) {
    const stem = video.name
      .replace(/\.mp4$/i, "")
      .replace(/[^a-z0-9_-]+/gi, "-")
      .slice(0, 100);
    const name = `${stem}-${video.sha256.slice(0, 12)}.mp4`;
    const item = yield* driveRequest(
      HttpClientRequest.put(
        `${GRAPH}/me/drive/root:/Microsoft%20Teams%20Chat%20Files/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=rename`,
      ).pipe(HttpClientRequest.bodyUint8Array(bytes, "video/mp4")),
      DriveItem,
      `the upload of ${name}`,
    );
    const { link } = yield* driveRequest(
      HttpClientRequest.post(
        `${GRAPH}/me/drive/items/${encodeURIComponent(item.id)}/createLink`,
      ).pipe(HttpClientRequest.bodyJsonUnsafe({ type: "view", scope: "organization" })),
      DriveLink,
      `organisation view access for the uploaded file ${name}`,
    );
    return [video.index, link.webUrl] as const;
  });

  const readOriginal = Effect.fn("Teams.readOriginal")(function* (
    chatId: string,
    messageId: string,
  ) {
    const original = messageOf(
      yield* read(
        `${placePath({ chatId })}/messages/${encodeURIComponent(messageId)}`,
        GraphMessage,
      ),
    );
    if (original === undefined || original.id !== messageId) {
      return yield* new TeamsError({
        reason: "refused",
        detail: "Cannot quote this Teams message. It may have been deleted or be a chat event.",
      });
    }
    return original;
  });

  const recipient = Effect.fn("Teams.recipient")(function* (chatId: string) {
    const { account, userId } = yield* signIn.access;
    const [sender = account.name] = account.name.split(" ");
    if (chatId === NOTES_CHAT_ID) {
      const members = [{ name: `${account.name} (own notes)`, email: account.email }];
      return {
        chat: { id: chatId, type: "oneOnOne" as const, name: "your own notes", members },
        sender,
      };
    }
    const path = placePath({ chatId });
    const [found, members] = yield* Effect.all(
      [
        read(path, GraphChat),
        // A chat's own `members` can stop at 25.
        readPages(`${path}/members`, GraphMember, MESSAGE_PAGES),
      ],
      { concurrency: 2 },
    );
    const chat = chatOf({ ...found, members: members.items }, userId);
    return yield* chat === undefined
      ? new TeamsError({ reason: "refused", detail: "T3 Code cannot send to this kind of chat." })
      : Effect.succeed({ chat, sender });
  });

  const channels = Effect.fn("Teams.channels")(function* (query: string) {
    const holdsQuery = teamsWordsIn(query);
    const joined = yield* readPages("/me/joinedTeams", GraphNamed, CHAT_PAGES);
    const [teams, failed] = yield* Effect.partition(
      joined.items,
      ({ id, displayName }) =>
        readPages(
          `/teams/${encodeURIComponent(id)}/channels?$select=id,displayName`,
          GraphNamed,
          CHAT_PAGES,
        ).pipe(
          Effect.map(({ items }) => ({
            teamId: id,
            name: displayName ?? "",
            channels: items
              .map((channel) => ({ channelId: channel.id, name: channel.displayName ?? "" }))
              .filter(({ name }) => holdsQuery(`${displayName ?? ""} ${name}`)),
          })),
          Effect.mapError((error) => ({ error, name: displayName ?? id })),
        ),
      { concurrency: READ_CONCURRENCY },
    );
    if (failed[0] !== undefined && teams.length === 0) return yield* failed[0].error;
    return {
      teams: teams.filter((team) => team.channels.length > 0),
      ...(failed.length > 0
        ? { incomplete: `Could not read: ${failed.map(({ name }) => name).join(", ")}.` }
        : {}),
    };
  });

  /** The newest messages of one place that match, newest first. */
  const readPlace = Effect.fn("Teams.readPlace")(function* (
    place: TeamsPlace,
    { query, since, limit }: Omit<TeamsMessagesQuery, "place">,
    maxPages: number,
  ) {
    const holdsQuery = teamsWordsIn(query ?? "");
    const isNew = ({ createdDateTime }: GraphMessage) =>
      since === undefined ||
      Option.match(DateTime.make(createdDateTime), {
        onNone: () => true,
        onSome: (sentAt) => DateTime.isGreaterThanOrEqualTo(sentAt, since),
      });
    // Channel messages come by their latest reply, so an old one says nothing about the next.
    const reachedSince = (items: ReadonlyArray<GraphMessage>) =>
      "chatId" in place && items.some((item) => !isNew(item));
    const matching = (items: ReadonlyArray<GraphMessage>) =>
      items.filter(isNew).flatMap((item) => {
        const message = messageOf(item);
        return message !== undefined &&
          holdsQuery(`${message.from ?? ""} ${message.subject ?? ""} ${message.text}`)
          ? [message]
          : [];
      });
    const { items, more } = yield* readPages(
      // Graph takes no order for a channel's messages.
      `${placePath(place)}/messages?$top=${PAGE_SIZE}${"chatId" in place ? "&$orderby=createdDateTime%20desc" : ""}`,
      GraphMessage,
      maxPages,
      (read) => reachedSince(read) || matching(read).length >= limit,
    );
    const found = matching(items);
    return {
      messages: found.slice(0, limit),
      more: found.length > limit || (more && !reachedSince(items)),
    };
  });

  const recentMessages = Effect.fn("Teams.recentMessages")(function* (
    query: Omit<TeamsMessagesQuery, "place">,
  ) {
    const { userId } = yield* signIn.access;
    const { chats, more } = yield* listChats(userId, 1);
    const wanted = chats.filter(({ lastMessageAt }) => {
      const at = lastMessageAt === undefined ? Option.none() : DateTime.make(lastMessageAt);
      return (
        query.since === undefined ||
        Option.isNone(at) ||
        DateTime.isGreaterThanOrEqualTo(at.value, query.since)
      );
    });
    const [read, failed] = yield* Effect.partition(
      wanted,
      (chat) =>
        readPlace({ chatId: chat.id }, query, 1).pipe(
          Effect.map((found) => ({ chat, ...found })),
          Effect.mapError((error) => ({ error, name: chat.name })),
        ),
      { concurrency: READ_CONCURRENCY },
    );
    if (failed[0] !== undefined && read.length === 0) return yield* failed[0].error;
    const oldest = read
      .flatMap(({ messages }) => messages.map(({ sentAt }) => sentAt))
      .toSorted()
      .at(-query.limit);
    const conversations = read.flatMap(({ chat, messages }) => {
      const kept = messages.filter(({ sentAt }) => oldest === undefined || sentAt >= oldest);
      return kept.length === 0
        ? []
        : [{ chatId: chat.id, name: chat.name, messages: kept.toReversed() }];
    });
    const found = read.reduce((total, { messages }) => total + messages.length, 0);
    const kept = conversations.reduce((total, { messages }) => total + messages.length, 0);
    const incomplete = [
      ...(failed.length > 0
        ? [`Could not read: ${failed.map(({ name }) => name).join(", ")}.`]
        : []),
      ...(kept < found ? [`${found - kept} older matches left out; raise limit.`] : []),
      ...(more && wanted.length === chats.length
        ? [`Only the ${chats.length} most recent chats were read.`]
        : []),
      ...(read.some((chat) => chat.more)
        ? [`Only each chat's latest ${PAGE_SIZE} messages were read; pass chatId for more.`]
        : []),
    ];
    return {
      conversations,
      ...(incomplete.length > 0 ? { incomplete: incomplete.join(" ") } : {}),
    };
  });

  const isSince = (since: DateTime.Utc) => (at: string | null | undefined) =>
    Option.exists(DateTime.make(at ?? ""), DateTime.isGreaterThanOrEqualTo(since));

  const appCards = Effect.fn("Teams.appCards")(function* (chatId: string, since: DateTime.Utc) {
    const isNew = isSince(since);
    const { items } = yield* readPages(
      `${placePath({ chatId })}/messages?$top=${PAGE_SIZE}&$orderby=createdDateTime%20desc`,
      GraphMessage,
      MESSAGE_PAGES,
      (read) => read.some(({ createdDateTime }) => !isNew(createdDateTime)),
    );
    return items
      .filter(({ createdDateTime, from }) => isNew(createdDateTime) && from?.application != null)
      .flatMap(({ attachments }) => (attachments ?? []).flatMap(({ content }) => content ?? []));
  });

  return Teams.of({
    appCards,
    forwardMessages: Effect.fn("Teams.forwardMessages")(function* (chatId, since) {
      // Graph supports gt only on lastModifiedDateTime, with a matching order.
      const filter = encodeURIComponent(`lastModifiedDateTime gt ${DateTime.formatIso(since)}`);
      const { items } = yield* readPages(
        `${placePath({ chatId })}/messages?$top=${PAGE_SIZE}&$orderby=lastModifiedDateTime%20desc&$filter=${filter}`,
        GraphMessage,
        "all",
      );
      return items.toReversed();
    }),
    chatWithCard: Effect.fn("Teams.chatWithCard")(function* (text, since) {
      const { items } = yield* readPages(
        `/me/chats?$expand=lastMessagePreview&$top=${PAGE_SIZE}&$orderby=lastMessagePreview/createdDateTime%20desc`,
        GraphChat,
        1,
      );
      const isNew = isSince(since);
      for (const { id, lastMessagePreview } of items) {
        if (!isNew(lastMessagePreview?.createdDateTime)) return undefined;
        if ((yield* appCards(id, since)).some((card) => card.includes(text))) return id;
      }
      return undefined;
    }),
    chats: Effect.fn("Teams.chats")(function* (query) {
      const { userId } = yield* signIn.access;
      return yield* findChats(yield* Cache.get(recent, userId), query, userId);
    }),
    knownChats: Effect.fn("Teams.knownChats")(function* (query) {
      const { userId } = yield* signIn.access;
      // Outlives this call, so a picker closed early still leaves the list for the next one.
      const reading = yield* Effect.forkIn(Cache.get(recent, userId), scope);
      const last = yield* Ref.get(known);
      const chats = last?.userId === userId ? last.chats : yield* Fiber.join(reading);
      return yield* findChats(chats, query, userId);
    }),
    recipient: Effect.fn("Teams.recipientWithQuote")(function* (chatId, replyToMessageId) {
      if (replyToMessageId === undefined) return yield* recipient(chatId);
      const [target, replyTo] = yield* Effect.all(
        [recipient(chatId), readOriginal(chatId, replyToMessageId)],
        { concurrency: 2 },
      );
      return { ...target, replyTo };
    }),
    channels,
    messages: Effect.fn("Teams.messages")(function* ({ place, ...query }) {
      if (place === undefined) return yield* recentMessages(query);
      const { messages, more } = yield* readPlace(place, query, MESSAGE_PAGES).pipe(
        Effect.mapError((error) =>
          error.reason === "refused" && "teamId" in place ? channelsNotApproved(error) : error,
        ),
      );
      return {
        conversations: [
          {
            ...("chatId" in place ? { chatId: place.chatId } : {}),
            messages: messages.toReversed(),
          },
        ],
        ...(more
          ? { incomplete: "There are older messages than these. `teams_graph` reads them all." }
          : {}),
      };
    }),
    picture: Effect.fn("Teams.picture")(function* (place, messageId, imageId) {
      const response = yield* get(
        `${GRAPH}${placePath(place)}/messages/${encodeURIComponent(messageId)}/hostedContents/${encodeURIComponent(imageId)}/$value`,
      );
      const bytes = yield* response.arrayBuffer.pipe(Effect.mapError(unreachable));
      return {
        mimeType: response.headers["content-type"] ?? "",
        base64: Base64.encode(new Uint8Array(bytes)),
      };
    }),
    graph: Effect.fn("Teams.graph")(function* (path) {
      const url = teamsGraphUrl(path);
      if (url === undefined) {
        return yield* new TeamsError({
          reason: "not-teams",
          detail: `T3 Code reads only Teams from Microsoft Graph, and ${path} is not one of its paths. Use /me/chats, /chats/{id}/messages, /me/joinedTeams, /teams/{id}/channels/{id}/messages and what is under them, without nested $expand.`,
        });
      }
      const body = yield* HttpClientResponse.schemaBodyJson(Schema.Json)(yield* get(url)).pipe(
        Effect.mapError(unreachable),
      );
      const next = Option.getOrUndefined(decodeNextLink(body))?.["@odata.nextLink"];
      return { body, ...(next === undefined ? {} : { next }) };
    }),
    send: Effect.fn("Teams.send")(function* (message, bytes = []) {
      const { messageId: editId, replyTo, videos = [] } = message;
      if (
        bytes.length !== videos.length ||
        (videos.length > 0 && (editId !== undefined || message.plain))
      ) {
        return yield* new TeamsError({
          reason: "refused",
          detail: "Videos require a new Teams card and all its MP4 files.",
        });
      }
      if (replyTo !== undefined) {
        if (editId !== undefined) {
          return yield* new TeamsError({
            reason: "refused",
            detail: "An edit cannot also be a reply.",
          });
        }
        const current = yield* readOriginal(message.chatId, replyTo.id);
        if (!sameMessage(current, replyTo)) {
          return yield* new TeamsError({
            reason: "refused",
            detail:
              "The quoted message changed during review. Nothing was sent. Read it again before replying.",
          });
        }
      }
      const videoUrls = new Map(
        yield* Effect.forEach(videos, (video, index) => publishVideo(video, bytes[index]!)),
      );
      const { accessToken, account } = yield* signIn.access;
      const [sender = account.name] = account.name.split(" ");
      const url = `${GRAPH}${placePath(message)}/messages`;
      const request =
        editId !== undefined
          ? HttpClientRequest.patch(`${url}/${encodeURIComponent(editId)}`)
          : HttpClientRequest.post(replyTo === undefined ? url : `${url}/replyWithQuote`);
      const body = {
        ...teamsMessageBody(
          { markdown: message.message, title: message.title, sender, videoUrls },
          message.plain === true,
        ),
        ...(message.pictures.length > 0
          ? {
              hostedContents: message.pictures.map(({ mimeType, base64 }, index) => ({
                "@microsoft.graph.temporaryId": String(index + 1),
                contentBytes: base64,
                contentType: mimeType,
              })),
            }
          : {}),
      };
      // Never retried: Graph has no idempotency key, so a second try could send it twice.
      const response = yield* httpClient
        .execute(
          request.pipe(
            HttpClientRequest.bearerToken(accessToken),
            HttpClientRequest.bodyJsonUnsafe(
              replyTo === undefined ? body : { messageIds: [replyTo.id], replyMessage: body },
            ),
          ),
        )
        .pipe(Effect.timeout(SEND_TIMEOUT), Effect.mapError(unknownOutcome));
      if (response.status >= 500) return yield* unknownOutcome(`HTTP ${response.status}`);
      if (response.status !== (editId === undefined ? 201 : 204)) {
        return yield* refused(response.status, response.headers["retry-after"]);
      }
      const messageId =
        editId ??
        (yield* HttpClientResponse.schemaBodyJson(GraphSent)(response).pipe(
          Effect.mapError(unknownOutcome),
        )).id;
      // It is sent by now, so a link Graph does not give is only left out.
      const saved = yield* Effect.result(
        read(`${placePath(message)}/messages/${encodeURIComponent(messageId)}`, GraphSent),
      );
      const webUrl = Result.isSuccess(saved) ? saved.success.webUrl : undefined;
      return { messageId, ...(webUrl ? { webUrl } : {}) };
    }),
  });
});

export const layer = Layer.effect(Teams, make);
