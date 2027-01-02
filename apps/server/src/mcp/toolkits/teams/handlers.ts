import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import { type TeamsChat, TeamsOutgoingMessage } from "@t3tools/contracts/teams";
import { tagsTeamsChat } from "@t3tools/shared/teamsChats";
import { teamsMessagePage, teamsRecipients } from "@t3tools/shared/teamsMessage";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import type * as Tool from "effect/ai/Tool";
import * as Digest from "effect/crypto/Digest";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";

import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as Settings from "../../../serverSettings.ts";
import { offerForward } from "../../../teams/forwardTarget.ts";
import * as Teams from "../../../teams/Teams.ts";
import * as TeamsAlerts from "../../../teams/TeamsAlerts.ts";
import { fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { mediaOf } from "./media.ts";
import { TeamsToolkit } from "./tools.ts";
import { readStagedVideos, stageVideos } from "./videoTransfer.ts";

const DEFAULT_MESSAGES = 50;
const PAGE_HEIGHT = 360;
const PICTURE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

// Some agents give up on a call after a minute.
const GRAPH_TIME = Duration.toMillis(Duration.seconds(45));
const GRAPH_INLINE_CHARS = 8_000;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const isGraphList = Schema.is(Schema.Struct({ value: Schema.Array(Schema.Json) }));

const encodeApproval = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      outgoing: TeamsOutgoingMessage,
      sender: Schema.String,
      target: Schema.optional(Schema.String),
    }),
  ),
);

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const NOT_SENT: Record<Exclude<McpClientInput.Approval, "accepted">, string> = {
  declined: "The user declined, so nothing was sent. Don't send it again unless they ask.",
  unconfirmed:
    "T3 Code has no approval from the user for this message, so nothing was sent. Call this again to ask them.",
  // Never read: the question is this call's answer.
  asked: "Waiting for approval.",
  unavailable: "This agent cannot show the user an approval card, so nothing was sent.",
};

const teamsSettings = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const { teams } = yield* settings.getSettings.pipe(Effect.mapError(failure));
  return teams;
});

/**
 * Where a call runs. A linked environment's call stays here: it comes from that environment's own
 * handler, which has asked its user. Only a full-access link is trusted to have done so, since its
 * agents already run as this environment's user.
 */
const route = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { sendFrom } = yield* teamsSettings;
  if (sendFrom === null) {
    return yield* refuse("Microsoft Teams is off on this machine. Turn it on in Settings → Tools.");
  }
  if (scope.client !== undefined) {
    if (scope.client.linked !== true || scope.client.access !== "full-access") {
      return yield* refuse("Only the user's own threads can use their Microsoft Teams.");
    }
    if (sendFrom !== scope.environmentId) {
      return yield* refuse(
        "That machine does not send Teams messages itself. Choose the signed-in one in Settings → Tools.",
      );
    }
  }
  return PeerForwarding.remoteTarget(scope, sendFrom);
});

/** For tools a linked machine calls here: an agent's own call would skip that machine's part. */
const linkedOnly = Effect.gen(function* () {
  yield* route;
  const { client } = yield* McpInvocationContext.McpInvocationContext;
  if (client === undefined) return yield* refuse("Only a linked machine can call this.");
});

const forwarded = Effect.fn("TeamsToolkit.forwarded")(function* <
  Name extends keyof typeof TeamsToolkit.tools,
>(name: Name, target: EnvironmentId, params: Tool.Parameters<(typeof TeamsToolkit.tools)[Name]>) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  if (Option.isNone(forwarding)) {
    return yield* refuse("This environment cannot reach linked environments.");
  }
  return yield* forwarding.value.call(scope, TeamsToolkit.tools[name], target, params);
});

const placeOf = (input: {
  readonly chatId?: string | undefined;
  readonly teamId?: string | undefined;
  readonly channelId?: string | undefined;
}): Effect.Effect<Teams.TeamsPlace | undefined, OrchestratorMcpFailure> => {
  const { chatId, teamId, channelId } = input;
  if (chatId !== undefined && teamId === undefined && channelId === undefined) {
    return Effect.succeed({ chatId });
  }
  if (chatId === undefined && teamId !== undefined && channelId !== undefined) {
    return Effect.succeed({ teamId, channelId });
  }
  return chatId === undefined && teamId === undefined && channelId === undefined
    ? Effect.undefined
    : Effect.fail(invalid("Pass chatId, or teamId with channelId."));
};

const readPicture = Effect.fn("TeamsToolkit.readPicture")(function* (
  input: Parameters<typeof placeOf>[0] & { readonly messageId: string; readonly imageId: string },
) {
  const place = yield* placeOf(input);
  if (place === undefined) return yield* invalid("Pass chatId, or teamId with channelId.");
  const teams = yield* Teams.Teams;
  return yield* teams.picture(place, input.messageId, input.imageId).pipe(Effect.mapError(failure));
});

/** Keeps what Teams answered in a file the calling agent can open. */
const saveFile = Effect.fn("TeamsToolkit.saveFile")(function* (
  name: string,
  extension: string,
  bytes: Uint8Array,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* (yield* Digest.Digest).digest(Digest.sha256, bytes).pipe(Effect.orDie);
  const file = path.join(
    config.browserArtifactsDir,
    `${name}-${Hex.encode(digest).slice(0, 16)}.${extension}`,
  );
  yield* fileSystem
    .makeDirectory(config.browserArtifactsDir, { recursive: true })
    .pipe(Effect.andThen(fileSystem.writeFile(file, bytes)), Effect.mapError(failure));
  return file;
});

const VIDEO_SHARING =
  "Videos upload to Microsoft Teams Chat Files in your OneDrive. Anyone in your organisation with the link can view them.";

/** The providers whose Auto mode reviews T3's own tool calls. Others may approve them unread. */
const REVIEWS_IN_AUTO: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/**
 * Whether the thread's mode lets a new message go out unseen. Full access sends, and in Auto the
 * provider has reviewed this call. Below them, that the user `toldToSend` is the agent's word, so it
 * only counts for a chat they tagged in this thread themselves.
 */
const modeSkipsReview = Effect.fn("TeamsToolkit.modeSkipsReview")(function* (
  chatId: string,
  toldToSend: boolean,
) {
  // The mode can change while a card is open. Its answer still decides.
  const context = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpRequestContext));
  if (context?.inputResponses?.["teams-send"] !== undefined) return false;
  const caller = yield* loadCaller();
  // A link below full access can start a thread here with messages it calls the user's.
  if (caller.caller === undefined || fencingLinkOrigin(caller) !== undefined) return false;
  const { runtimeMode, interactionMode } = caller.limits;
  const ceiling = caller.scope.runtimeModeCeiling;
  const mode = ceiling && isRuntimeModeAbove(runtimeMode, ceiling) ? ceiling : runtimeMode;
  if (interactionMode !== "plan") {
    if (mode === "full-access") return true;
    if (mode === "auto") {
      const { providerInstanceId } = caller.caller;
      const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
      const provider = providers.find(({ instanceId }) => instanceId === providerInstanceId);
      if (provider !== undefined && REVIEWS_IN_AUTO.has(provider.driver)) return true;
    }
  }
  if (!toldToSend) return false;
  const { messages } = yield* caller.threads
    .getThreadRecords(caller.caller.id, ["messages"], { messageRoles: ["user"] })
    .pipe(Effect.mapError(failure));
  return messages.some(
    ({ createdBy, scheduledTaskId, text }) =>
      createdBy === "user" && scheduledTaskId === undefined && tagsTeamsChat(text, chatId),
  );
});

/**
 * Whether a new message may go out unseen: to any chat, or only to those the user listed. Whether it
 * fits a chat's note is the agent's word, so it has to repeat the current note to show it read it.
 */
const maySkipReview = Effect.fn("TeamsToolkit.maySkipReview")(function* (
  chatId: string,
  toldToSend: boolean,
  noteCheck: { readonly note: string; readonly fits: boolean } | undefined,
) {
  const { sendWithoutReview, chatsWithoutReview } = yield* teamsSettings;
  const { managedPolicy } = yield* Settings.ServerSettingsService;
  // An organization that locks the setting off means every chat.
  const listed =
    !isManagedSettingPath(managedPolicy, "teams.sendWithoutReview") &&
    Object.hasOwn(chatsWithoutReview, chatId)
      ? chatsWithoutReview[chatId]
      : undefined;
  if (!sendWithoutReview && listed === undefined) return false;
  if (!(yield* modeSkipsReview(chatId, toldToSend))) return false;
  if (sendWithoutReview || listed === undefined || listed.note === "") return true;
  if (noteCheck?.note.trim() !== listed.note) {
    return yield* invalid(
      `Not sent yet. The user lets messages to this chat skip their review only within this note: ${encodeJson(listed.note)}. Call this again with noteCheck.`,
    );
  }
  return noteCheck.fits;
});

/** The page the user approves: everyone who gets the message, and the message as Teams shows it. */
const approvalPage = Effect.fn("TeamsToolkit.approvalPage")(function* (
  title: string,
  chat: TeamsChat,
  sender: string,
  { title: heading, message: markdown, pictures, videos }: TeamsOutgoingMessage,
  quote: string | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "teams_send");
  const htmlRender = yield* HtmlRender.HtmlRender;
  return yield* htmlRender
    .draw({
      threadId: thread.threadId,
      title,
      height: PAGE_HEIGHT,
      html: teamsMessagePage(
        { markdown, title: heading, sender },
        {
          recipients: teamsRecipients(chat.members),
          quote,
          videoLabels: new Map(
            videos?.map(({ index, name, sizeBytes }) => [
              index,
              `${name} (${sizeBytes.toLocaleString("en-US")} bytes)`,
            ]),
          ),
          ...(videos?.length ? { sharing: VIDEO_SHARING } : {}),
          pictures: pictures.map(({ mimeType, base64 }) => `data:${mimeType};base64,${base64}`),
        },
      ),
    })
    .pipe(Effect.mapError(failure));
});

export const layer = McpToolAccess.toLayer(TeamsToolkit, {
  teams_chats: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const target = yield* route;
      if (target !== undefined) return yield* forwarded("teams_chats", target, input);
      const teams = yield* Teams.Teams;
      return { chats: yield* teams.chats(input.query ?? "").pipe(Effect.mapError(failure)) };
    }),
  ),
  teams_channels: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const target = yield* route;
      if (target !== undefined) return yield* forwarded("teams_channels", target, input);
      const teams = yield* Teams.Teams;
      return yield* teams.channels(input.query ?? "").pipe(Effect.mapError(failure));
    }),
  ),
  teams_messages: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const place = yield* placeOf(input);
      const since = Option.getOrUndefined(
        Option.map(DateTime.make(input.since ?? ""), DateTime.toUtc),
      );
      if (input.since !== undefined && since === undefined) {
        return yield* invalid("since is not an ISO 8601 time.");
      }
      const target = yield* route;
      if (target !== undefined) return yield* forwarded("teams_messages", target, input);
      const teams = yield* Teams.Teams;
      return yield* teams
        .messages({ place, query: input.query, since, limit: input.limit ?? DEFAULT_MESSAGES })
        .pipe(Effect.mapError(failure));
    }),
  ),
  teams_graph: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const target = yield* route;
      const teams = yield* Teams.Teams;
      const readPage = (path: string) =>
        target === undefined
          ? teams.graph(path).pipe(Effect.mapError(failure))
          : forwarded("teams_graph_page", target, { path });
      const until = (yield* Clock.currentTimeMillis) + GRAPH_TIME;
      const { body, next: second } = yield* readPage(input.path);
      const encoder = new TextEncoder();
      if (!isGraphList(body)) {
        const text = encodeJson(body);
        return text.length <= GRAPH_INLINE_CHARS
          ? { result: body }
          : { file: yield* saveFile("teams-graph", "json", encoder.encode(text)) };
      }
      const items = [...body.value];
      let next = second;
      let incomplete: string | undefined;
      while (next !== undefined) {
        if ((yield* Clock.currentTimeMillis) >= until) {
          incomplete = "There is more: call this again, with the address in `next` as `path`.";
          break;
        }
        const page = yield* Effect.result(readPage(next));
        if (Result.isFailure(page)) {
          // What was read is kept, and `next` still names the page that failed.
          incomplete = `Stopped before the end: ${page.failure.message}`;
          break;
        }
        if (isGraphList(page.success.body)) items.push(...page.success.body.value);
        next = page.success.next;
      }
      const lines = items.map((item) => encodeJson(item)).join("\n");
      return {
        items: items.length,
        ...(lines.length <= GRAPH_INLINE_CHARS
          ? { result: items }
          : { file: yield* saveFile("teams-graph", "jsonl", encoder.encode(`${lines}\n`)) }),
        ...(next === undefined ? {} : { next }),
        ...(incomplete === undefined ? {} : { incomplete }),
      };
    }),
  ),
  teams_picture: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const target = yield* route;
      const { mimeType, base64 } = yield* target === undefined
        ? readPicture(input)
        : forwarded("teams_picture_data", target, input);
      const extension = PICTURE_EXTENSIONS[mimeType.split(";", 1)[0] ?? ""];
      const bytes = Base64.decode(base64);
      if (extension === undefined || Result.isFailure(bytes)) {
        return yield* invalid(`Teams answered with ${mimeType || "something"}, not a picture.`);
      }
      return { path: yield* saveFile("teams-picture", extension, bytes.success) };
    }),
  ),
  teams_send: McpToolAccess.writes(
    ({ chatId, title, message, plain, messageId, replyToMessageId, skipReview, noteCheck }) =>
      Effect.gen(function* () {
        const target = yield* route;
        const teams = yield* Teams.Teams;
        if (messageId !== undefined && replyToMessageId !== undefined) {
          return yield* invalid("An edit cannot also be a reply.");
        }
        const { pictures, videos, contents } = yield* mediaOf(message);
        const hasMedia = pictures.length > 0 || videos.length > 0;
        if (messageId !== undefined && hasMedia) {
          return yield* invalid("An edit cannot add media. Send a new message.");
        }
        if (plain && videos.length > 0)
          return yield* invalid("Send MP4 videos in a Teams card. Omit plain.");
        const { chat, sender, replyTo } = yield* target === undefined
          ? teams.recipient(chatId, replyToMessageId).pipe(Effect.mapError(failure))
          : forwarded("teams_chat", target, { chatId, replyToMessageId });
        if (replyTo?.id !== replyToMessageId) {
          return yield* refuse(
            "The sending machine did not return the requested Teams message. Nothing was sent.",
          );
        }
        const outgoing: TeamsOutgoingMessage = {
          chatId,
          title,
          message,
          plain,
          messageId,
          replyTo,
          pictures,
          ...(videos.length > 0 ? { videos } : {}),
        };
        const others = chat.members.length === 1 ? "" : ` (${chat.members.length} other people)`;
        if (
          messageId !== undefined ||
          !(yield* maySkipReview(chatId, skipReview === true && !hasMedia, noteCheck))
        ) {
          const digest = yield* (yield* Digest.Digest)
            .digest(
              Digest.sha256,
              new TextEncoder().encode(encodeApproval({ outgoing, sender, target })),
            )
            .pipe(Effect.orDie);
          const quote =
            replyTo === undefined
              ? undefined
              : `${replyTo.from ?? "Unknown sender"} · ${replyTo.sentAt}\n${replyTo.text || "[No text]"}`;
          const action =
            messageId !== undefined
              ? `Replace your Teams message to ${chat.name}${others} with this one`
              : `Send this Teams ${quote === undefined ? "message" : "reply"} to ${chat.name}${others}`;
          const question = `${action}, labelled as written by your AI assistant?`;
          const answer = yield* McpClientInput.askApproval({
            key: "teams-send",
            state: `teams-send ${Hex.encode(digest)}`,
            message: [
              question,
              videos.length > 0 && VIDEO_SHARING,
              quote?.replace(/^/gm, "> "),
              title,
              message,
            ]
              .filter(Boolean)
              .join("\n\n"),
            page: approvalPage(question, chat, sender, outgoing, quote),
          });
          if (answer !== "accepted") return yield* refuse(NOT_SENT[answer]);
        }
        const sent = yield* target === undefined
          ? teams.send(outgoing, contents).pipe(Effect.mapError(failure))
          : videos.length === 0
            ? forwarded("teams_deliver", target, outgoing)
            : Effect.scoped(
                Effect.gen(function* () {
                  const videoUploads = yield* stageVideos(target, videos, contents);
                  return yield* forwarded("teams_deliver", target, { ...outgoing, videoUploads });
                }),
              );
        return { sentTo: `${chat.name}${others}`, ...sent };
      }),
    { linkedCallers: { refused: "send Teams messages without asking its own user" } },
  ),
  teams_known_chats: McpToolAccess.reads(({ query }) =>
    Effect.gen(function* () {
      yield* linkedOnly;
      const teams = yield* Teams.Teams;
      return { chats: yield* teams.knownChats(query).pipe(Effect.mapError(failure)) };
    }),
  ),
  teams_chat: McpToolAccess.reads(({ chatId, replyToMessageId }) =>
    Effect.gen(function* () {
      yield* linkedOnly;
      const teams = yield* Teams.Teams;
      return yield* teams.recipient(chatId, replyToMessageId).pipe(Effect.mapError(failure));
    }),
  ),
  teams_graph_page: McpToolAccess.reads(({ path }) =>
    Effect.gen(function* () {
      yield* linkedOnly;
      const teams = yield* Teams.Teams;
      return yield* teams.graph(path).pipe(Effect.mapError(failure));
    }),
  ),
  teams_picture_data: McpToolAccess.reads((input) =>
    linkedOnly.pipe(Effect.andThen(readPicture(input))),
  ),
  teams_deliver: McpToolAccess.writes(
    ({ videoUploads, ...outgoing }) =>
      Effect.gen(function* () {
        yield* linkedOnly;
        const teams = yield* Teams.Teams;
        const bytes = yield* readStagedVideos(outgoing.videos ?? [], videoUploads ?? []);
        return yield* teams.send(outgoing, bytes).pipe(Effect.mapError(failure));
      }),
    { linkedCallers: "allowed" },
  ),
  teams_forward_target: McpToolAccess.reads((query) =>
    Effect.gen(function* () {
      const { client } = yield* McpInvocationContext.McpInvocationContext;
      if (!client?.linked || client.access === "read-only")
        return yield* refuse("Only a link with launch access can route forwards.");
      return yield* offerForward(query).pipe(Effect.mapError(failure));
    }),
  ),
  teams_alert: McpToolAccess.writes(
    (alert) =>
      Effect.gen(function* () {
        yield* linkedOnly;
        const alerts = yield* TeamsAlerts.TeamsAlerts;
        return { sent: yield* alerts.send(alert).pipe(Effect.mapError(failure)) };
      }),
    { linkedCallers: "allowed" },
  ),
  teams_alert_answers: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* linkedOnly;
      const alerts = yield* TeamsAlerts.TeamsAlerts;
      return { answers: yield* alerts.answers(input).pipe(Effect.mapError(failure)) };
    }),
  ),
});
