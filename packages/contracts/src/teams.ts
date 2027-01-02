import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  LoadBalancingWeights,
  ProjectId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2UserInputQuestion } from "./userInputQuestion.ts";

export const TEAMS_NOTE_MAX_LENGTH = 500;

/** A chat the user lets agents message without showing them first. */
export const TeamsChatWithoutReview = Schema.Struct({
  /** Its name when the user picked it, for Settings. */
  name: Schema.String,
  /** What messages may be about, in the user's words. Empty allows anything. */
  note: TrimmedString.check(Schema.isMaxLength(TEAMS_NOTE_MAX_LENGTH)),
});
export type TeamsChatWithoutReview = typeof TeamsChatWithoutReview.Type;

export const TeamsSettings = Schema.Struct({
  /**
   * The environment whose Microsoft Teams sign-in this one's agents send with: this one, or one it
   * links to. Null turns their Teams tools off.
   */
  sendFrom: Schema.NullOr(EnvironmentId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /**
   * Lets a new message go out unseen: to any chat in Full access, and in Auto where the provider
   * reviews it. In the other modes, only to a chat the user tagged, when they say to send it.
   */
  sendWithoutReview: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /** While `sendWithoutReview` is off, the only chats that work as if it were on, by chat id. */
  chatsWithoutReview: Schema.Record(TrimmedNonEmptyString, TeamsChatWithoutReview).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
});
export type TeamsSettings = typeof TeamsSettings.Type;

export const TeamsAccount = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
});
export type TeamsAccount = typeof TeamsAccount.Type;

const ForwardOptions = Schema.Struct({
  enabled: Schema.Boolean,
  projectId: Schema.NullOr(ProjectId),
  autoBalance: Schema.Boolean,
  modelSelection: Schema.optionalKey(ModelSelection),
});
export const TeamsForwardSettings = Schema.Union([
  Schema.Struct({ ...ForwardOptions.fields, weights: Schema.optionalKey(LoadBalancingWeights) }),
  // Changing a preference must never restore an older opt-in or project.
  Schema.Struct({ weights: LoadBalancingWeights }),
]);
export type TeamsForwardSettings = typeof TeamsForwardSettings.Type;

export const TeamsForwardStatus = Schema.Struct({
  ...ForwardOptions.fields,
  effectiveModel: Schema.NullOr(ModelSelection),
  projects: Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(ProjectId),
      title: Schema.String,
      model: Schema.NullOr(Schema.String),
    }),
  ),
});
export type TeamsForwardStatus = typeof TeamsForwardStatus.Type;

/** This environment's own sign-in and alerts, whichever machine `sendFrom` names. */
export const TeamsStatus = Schema.Struct({
  account: Schema.NullOr(TeamsAccount),
  forwards: Schema.optional(TeamsForwardStatus),
  /** Whether alerts are on. Absent from older servers. */
  alerts: Schema.optional(Schema.Boolean),
  /** Whether this server already has a default alerts workflow URL configured. */
  defaultAlertsWebhook: Schema.optional(Schema.Boolean),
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
  webhookUrl: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4_000))),
});
export type TeamsAlertsInput = typeof TeamsAlertsInput.Type;

/** Tells the user that a thread waits on them. They answer `questions` in the message itself. */
export const TeamsAlert = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  message: Schema.String,
  questions: Schema.Array(OrchestrationV2UserInputQuestion),
  threadUrl: Schema.optional(TrimmedNonEmptyString),
});
export type TeamsAlert = typeof TeamsAlert.Type;

/** `sent` is false while alerts are off. */
export const TeamsAlertSent = Schema.Struct({ sent: Schema.Boolean });
export type TeamsAlertSent = typeof TeamsAlertSent.Type;

export const TeamsAlertAnswersInput = Schema.Struct({
  alertIds: Schema.Array(TrimmedNonEmptyString),
  /** When the oldest of them was sent, in ISO 8601. */
  since: Schema.String,
});
export type TeamsAlertAnswersInput = typeof TeamsAlertAnswersInput.Type;

/** What the user filled in on alerts and sent, by the id of each input, oldest first. */
export const TeamsAlertAnswers = Schema.Struct({
  answers: Schema.Array(
    Schema.Struct({
      alertId: Schema.String,
      inputs: Schema.Record(Schema.String, Schema.String),
    }),
  ),
});
export type TeamsAlertAnswers = typeof TeamsAlertAnswers.Type;

export const TeamsChatsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
});
export type TeamsChatsInput = typeof TeamsChatsInput.Type;

export const TeamsChatsResult = Schema.Struct({ chats: Schema.Array(TeamsChat) });
export type TeamsChatsResult = typeof TeamsChatsResult.Type;

export const TeamsMessage = Schema.Struct({
  id: Schema.String,
  from: Schema.optional(Schema.String),
  sentAt: Schema.String,
  editedAt: Schema.optional(Schema.String),
  subject: Schema.optional(Schema.String),
  importance: Schema.optional(Schema.String),
  text: Schema.String,
  /** Ids of the pictures in it, in the order its text numbers them. */
  images: Schema.optional(Schema.Array(Schema.String)),
});
export type TeamsMessage = typeof TeamsMessage.Type;

export const TeamsRecipient = Schema.Struct({
  chat: TeamsChat,
  sender: Schema.String,
  replyTo: Schema.optional(TeamsMessage),
});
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
  /** The chat message to quote in a new reply. */
  replyTo: Schema.optional(TeamsMessage),
  pictures: Schema.Array(TeamsPicture),
  /** MP4s are uploaded separately after review. Index counts both pictures and videos. */
  videos: Schema.optional(
    Schema.Array(
      Schema.Struct({
        index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        name: TrimmedNonEmptyString,
        sizeBytes: Schema.Int.check(Schema.isGreaterThan(0)),
        sha256: TrimmedNonEmptyString,
      }),
    ),
  ),
});
export type TeamsOutgoingMessage = typeof TeamsOutgoingMessage.Type;

export const TeamsSentMessage = Schema.Struct({
  messageId: Schema.String,
  webUrl: Schema.optional(Schema.String),
});
export type TeamsSentMessage = typeof TeamsSentMessage.Type;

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
