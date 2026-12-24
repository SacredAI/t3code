import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TeamsSettings = Schema.Struct({
  /**
   * The environment whose Microsoft Teams sign-in this one's agents send with: this one, or one it
   * links to. Null turns their Teams tools off.
   */
  sendFrom: Schema.NullOr(EnvironmentId).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});
export type TeamsSettings = typeof TeamsSettings.Type;

export const TeamsAccount = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
});
export type TeamsAccount = typeof TeamsAccount.Type;

/** This environment's own sign-in, whichever machine `sendFrom` names. */
export const TeamsStatus = Schema.Struct({ account: Schema.NullOr(TeamsAccount) });
export type TeamsStatus = typeof TeamsStatus.Type;

/** A device-flow code the user enters at `verificationUri` in any browser. */
export const TeamsSignInPrompt = Schema.Struct({
  userCode: TrimmedNonEmptyString,
  verificationUri: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
export type TeamsSignInPrompt = typeof TeamsSignInPrompt.Type;

export const TeamsChat = Schema.Struct({
  id: TrimmedNonEmptyString,
  type: Schema.Literals(["oneOnOne", "group", "meeting"]),
  /** The chat's topic, or the other members' names. */
  name: Schema.String,
  members: Schema.Array(Schema.String),
});
export type TeamsChat = typeof TeamsChat.Type;

export const TeamsChatsInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(200)),
});
export type TeamsChatsInput = typeof TeamsChatsInput.Type;

export const TeamsChatsResult = Schema.Struct({ chats: Schema.Array(TeamsChat) });
export type TeamsChatsResult = typeof TeamsChatsResult.Type;

export const TeamsErrorReason = Schema.Literals([
  "signed-out",
  "not-started",
  "cancelled",
  "denied",
  "expired",
  "refused",
  "unreachable",
  "unknown-outcome",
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
