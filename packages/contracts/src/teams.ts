import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TeamsSettings = Schema.Struct({
  /**
   * The environment whose Microsoft Teams sign-in this one's agents send with: this one, or one it
   * links to. Null turns their Teams tools off.
   */
  sendFrom: Schema.NullOr(EnvironmentId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** Lets a message go out unseen to a chat the user tagged, when they tell the agent to send it. */
  sendWithoutReview: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});
export type TeamsSettings = typeof TeamsSettings.Type;

export const TeamsAccount = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
});
export type TeamsAccount = typeof TeamsAccount.Type;

/** Alerts are on. `replies` is whether T3 Code can read the chat they go to. */
export const TeamsAlertsStatus = Schema.Struct({ replies: Schema.Boolean });
export type TeamsAlertsStatus = typeof TeamsAlertsStatus.Type;

/** This environment's own sign-in and alerts, whichever machine `sendFrom` names. */
export const TeamsStatus = Schema.Struct({
  account: Schema.NullOr(TeamsAccount),
  /** Null while off. Absent from older servers. */
  alerts: Schema.optional(Schema.NullOr(TeamsAlertsStatus)),
});
export type TeamsStatus = typeof TeamsStatus.Type;

/** A device-flow code the user enters at `verificationUri` in any browser. */
export const TeamsSignInPrompt = Schema.Struct({
  userCode: TrimmedNonEmptyString,
  verificationUri: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
export type TeamsSignInPrompt = typeof TeamsSignInPrompt.Type;

export const TeamsMember = Schema.Struct({
  name: Schema.String,
  email: Schema.optional(Schema.String),
});
export type TeamsMember = typeof TeamsMember.Type;

export const TeamsChat = Schema.Struct({
  id: TrimmedNonEmptyString,
  type: Schema.Literals(["oneOnOne", "group", "meeting"]),
  /** The chat's topic, or the other members' names. */
  name: Schema.String,
  /** Everyone but the signed-in user. */
  members: Schema.Array(TeamsMember),
  lastMessageAt: Schema.optional(Schema.String),
});
export type TeamsChat = typeof TeamsChat.Type;

/** The webhook of a Teams workflow that messages people in the signed-in user's organization. */
export const TeamsAlertsInput = Schema.Struct({
  webhookUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
});
export type TeamsAlertsInput = typeof TeamsAlertsInput.Type;

/** Tells the user that a thread waits on them. Its `id` is in the card, so a reply can name it. */
export const TeamsAlert = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  message: Schema.String,
  /** For what a reply can settle. The machine that sends leaves it out if it can't read replies. */
  howToReply: Schema.optional(Schema.String),
  threadUrl: TrimmedNonEmptyString,
});
export type TeamsAlert = typeof TeamsAlert.Type;

export const TeamsAlertsSent = Schema.Struct({ alerts: Schema.NullOr(TeamsAlertsStatus) });
export type TeamsAlertsSent = typeof TeamsAlertsSent.Type;

export const TeamsAlertRepliesInput = Schema.Struct({
  alertIds: Schema.Array(TrimmedNonEmptyString),
  /** When the oldest of them was sent, in ISO 8601. */
  since: Schema.String,
});
export type TeamsAlertRepliesInput = typeof TeamsAlertRepliesInput.Type;

/** What the user wrote back to an alert, oldest first. */
export const TeamsAlertReplies = Schema.Struct({
  replies: Schema.Array(
    Schema.Struct({ alertId: Schema.String, messageId: Schema.String, text: Schema.String }),
  ),
});
export type TeamsAlertReplies = typeof TeamsAlertReplies.Type;

export const TeamsChatsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
});
export type TeamsChatsInput = typeof TeamsChatsInput.Type;

export const TeamsChatsResult = Schema.Struct({ chats: Schema.Array(TeamsChat) });
export type TeamsChatsResult = typeof TeamsChatsResult.Type;

/** A chat a message can go to, and the first name it goes out under. */
export const TeamsRecipient = Schema.Struct({ chat: TeamsChat, sender: Schema.String });
export type TeamsRecipient = typeof TeamsRecipient.Type;

export const TeamsPicture = Schema.Struct({
  mimeType: Schema.String,
  base64: Schema.String,
});
export type TeamsPicture = typeof TeamsPicture.Type;

/** A message the user approved, or let go out unseen. `pictures` are the ones its Markdown names, in order. */
export const TeamsOutgoingMessage = Schema.Struct({
  chatId: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  message: Schema.String,
  /** An ordinary chat message instead of a card. */
  plain: Schema.optional(Schema.Boolean),
  /** The user's own message to replace, instead of sending a new one. */
  messageId: Schema.optional(Schema.String),
  pictures: Schema.Array(TeamsPicture),
});
export type TeamsOutgoingMessage = typeof TeamsOutgoingMessage.Type;

export const TeamsSentMessage = Schema.Struct({
  messageId: Schema.String,
  webUrl: Schema.optional(Schema.String),
});
export type TeamsSentMessage = typeof TeamsSentMessage.Type;

export const TeamsMessage = Schema.Struct({
  id: Schema.String,
  from: Schema.optional(Schema.String),
  sentAt: Schema.String,
  subject: Schema.optional(Schema.String),
  importance: Schema.optional(Schema.String),
  text: Schema.String,
  /** Ids of the pictures in it, in the order its text numbers them. */
  images: Schema.optional(Schema.Array(Schema.String)),
});
export type TeamsMessage = typeof TeamsMessage.Type;

export const TeamsMessagesResult = Schema.Struct({
  /** Oldest message first in each. */
  conversations: Schema.Array(
    Schema.Struct({
      chatId: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String),
      messages: Schema.Array(TeamsMessage),
    }),
  ),
  /** What this answer leaves out. */
  incomplete: Schema.optional(Schema.String),
});
export type TeamsMessagesResult = typeof TeamsMessagesResult.Type;

export const TeamsChannelsResult = Schema.Struct({
  teams: Schema.Array(
    Schema.Struct({
      teamId: Schema.String,
      name: Schema.String,
      channels: Schema.Array(Schema.Struct({ channelId: Schema.String, name: Schema.String })),
    }),
  ),
  /** What this answer leaves out. */
  incomplete: Schema.optional(Schema.String),
});
export type TeamsChannelsResult = typeof TeamsChannelsResult.Type;

/** One answer of Microsoft Graph, and the path of the page after it. */
export const TeamsGraphPage = Schema.Struct({
  body: Schema.Json,
  next: Schema.optional(Schema.String),
});
export type TeamsGraphPage = typeof TeamsGraphPage.Type;

export const TeamsErrorReason = Schema.Literals([
  "signed-out",
  "not-started",
  "cancelled",
  "denied",
  "expired",
  "refused",
  "unreachable",
  "unknown-outcome",
  "not-teams",
]);
export type TeamsErrorReason = typeof TeamsErrorReason.Type;

export class TeamsError extends Schema.TaggedError<TeamsError>()("TeamsError", {
  reason: TeamsErrorReason,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
