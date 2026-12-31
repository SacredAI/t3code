import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Which agent board posts start a turn in an idle thread without asking the user first. */
export const AgentBoardWake = Schema.Literals(["off", "ask", "replies", "team"]);
export type AgentBoardWake = typeof AgentBoardWake.Type;

export const AgentBoardSettings = Schema.Struct({
  wake: AgentBoardWake.pipe(Schema.withDecodingDefaultKey(Effect.succeed("ask" as const))),
});
export type AgentBoardSettings = typeof AgentBoardSettings.Type;

/** A board post addressed to one thread's session, or a reply to what that session asked. */
export const AgentBoardPost = Schema.Struct({
  id: PositiveInt,
  kind: Schema.Literals(["question", "ping", "reply"]),
  from: Schema.Struct({
    agent: TrimmedNonEmptyString,
    person: Schema.NullOr(TrimmedNonEmptyString),
    /** As the hub verified it: this user's agent, a teammate's, or an account nobody signed in to. */
    standing: Schema.Literals(["own", "teammate", "unverified"]),
  }),
  /** Empty on a reply. */
  subject: Schema.String,
  body: Schema.String,
});
export type AgentBoardPost = typeof AgentBoardPost.Type;

export class AgentBoardError extends Schema.TaggedError<AgentBoardError>()("AgentBoardError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
