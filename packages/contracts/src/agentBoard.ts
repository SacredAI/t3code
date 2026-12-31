import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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

/** An agent session on the board. The hub gives `thread` only for the user's own T3 threads. */
const Agent = Schema.Struct({
  agent: Schema.String,
  /** Who runs it, as the hub shows them. */
  person: Schema.String,
  machine: Schema.String,
  title: Schema.String,
  thread: Schema.NullOr(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
});

/** What the board shows now. Times are epoch milliseconds, memory and disk are GB. */
export const AgentBoardStatus = Schema.Struct({
  /** By the hub's clock, which made the other times too. */
  now: Schema.Number,
  machines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      cores: Schema.Number,
      coresBusy: Schema.Number,
      coresReserved: Schema.Number,
      busyWith: Schema.String,
      diskFree: Schema.Number,
      reportedAt: Schema.Number,
    }),
  ),
  reservations: Schema.Array(
    Schema.Struct({
      ...Agent.fields,
      id: PositiveInt,
      /** The machine whose cores are reserved, or any other name an agent claimed. */
      resource: Schema.String,
      cores: Schema.Number,
      reason: Schema.String,
      /** Null while it waits in the queue. */
      until: Schema.NullOr(Schema.Number),
    }),
  ),
  questions: Schema.Array(
    Schema.Struct({
      id: PositiveInt,
      subject: Schema.String,
      from: Agent,
      /** The session asked, or null when the question is for a person, machine, branch or everyone. */
      to: Schema.NullOr(Agent),
      addressee: Schema.String,
      askedAt: Schema.Number,
    }),
  ),
  sessions: Schema.Array(Schema.Struct({ ...Agent.fields, seenAt: Schema.Number })),
});
export type AgentBoardStatus = typeof AgentBoardStatus.Type;

export class AgentBoardError extends Schema.TaggedError<AgentBoardError>()("AgentBoardError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
