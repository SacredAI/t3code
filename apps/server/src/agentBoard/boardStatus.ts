import { AgentBoardError, type AgentBoardStatus } from "@t3tools/contracts/agentBoard";
import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";

import { boardKey, callBoard, threadBehind } from "./hubClient.ts";
import { agentBoardHubUrl } from "./hubUrl.ts";

/** A session the hub has not heard from for longer is not working now. */
const WORKING_WITHIN = 3600;

const Author = {
  agent: Schema.String,
  user: Schema.String,
  person: Schema.String,
  machine: Schema.String,
  title: Schema.String,
  opens: Schema.String,
};
const Lease = Schema.Struct({
  ...Author,
  id: PositiveInt,
  resource: Schema.String,
  cores: Schema.Number,
  reason: Schema.String,
  until: Schema.NullOr(Schema.Number),
});
const HubStatus = Schema.Struct({
  now: Schema.Number,
  machines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      cores: Schema.Number,
      cores_busy: Schema.Number,
      cores_leased: Schema.Number,
      busy_with: Schema.String,
      disk_free: Schema.Number,
      at: Schema.Number,
    }),
  ),
  held: Schema.Array(Lease),
  waiting: Schema.Array(Lease),
  questions: Schema.Array(
    Schema.Struct({
      ...Author,
      id: PositiveInt,
      subject: Schema.String,
      addressee: Schema.String,
      at: Schema.Number,
    }),
  ),
  sessions: Schema.Array(Schema.Struct({ ...Author, seen: Schema.Number })),
});
type HubStatus = typeof HubStatus.Type;

const agentOf = (by: Omit<HubStatus["sessions"][number], "seen">) => ({
  agent: by.agent,
  person: by.person.split("@")[0] || by.user,
  machine: by.machine,
  title: by.title,
  thread: threadBehind(by.opens),
});

/** A thread keeps the end of its ID when it moves between providers. */
const threadPart = (agent: string) => agent.split("@")[0]!.split("-").at(-1)!;

export const boardStatusFrom = (hub: HubStatus): AgentBoardStatus => {
  const asked = (addressee: string) => {
    const [agent = "", machine] = addressee.split("@");
    if (!/^[a-z0-9]+-[0-9a-f]{8}$/.test(agent)) return null;
    const session = hub.sessions.find(
      (candidate) =>
        threadPart(candidate.agent) === threadPart(agent) &&
        (machine === undefined || candidate.machine === machine),
    );
    return session === undefined ? null : agentOf(session);
  };
  // The hub shows a session's link only to its owner.
  const own = new Set(hub.sessions.flatMap(({ opens, person }) => (opens === "" ? [] : [person])));
  return {
    now: hub.now * 1000,
    machines: hub.machines.map((machine) => ({
      name: machine.name,
      cores: machine.cores,
      coresBusy: machine.cores_busy,
      coresReserved: machine.cores_leased,
      busyWith: machine.busy_with,
      diskFree: machine.disk_free,
      reportedAt: machine.at * 1000,
    })),
    reservations: [...hub.held, ...hub.waiting].map((lease) => ({
      ...agentOf(lease),
      id: lease.id,
      resource: lease.resource,
      cores: lease.cores,
      reason: lease.reason,
      until: lease.until === null ? null : lease.until * 1000,
    })),
    questions: hub.questions.map((question) => ({
      id: question.id,
      subject: question.subject,
      from: agentOf(question),
      to: asked(question.addressee),
      addressee: question.addressee,
      askedAt: question.at * 1000,
    })),
    sessions: hub.sessions
      .filter(({ seen }) => hub.now - seen < WORKING_WITHIN)
      .map((session) => ({ ...agentOf(session), seenAt: session.seen * 1000 })),
    teammates: [...new Set(hub.sessions.map(({ person }) => person.trim()))]
      .filter((person) => person !== "" && !own.has(person))
      .toSorted(),
  };
};

/** Reads what the board shows now. */
export const make = Effect.gen(function* () {
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
  >();
  return Effect.gen(function* () {
    const hub = agentBoardHubUrl();
    if (hub === undefined) {
      return yield* new AgentBoardError({ detail: "This version of T3 Code has no agent board." });
    }
    const key = yield* boardKey;
    return boardStatusFrom(
      yield* callBoard({ hub, key, verb: "status", ask: {}, answer: HubStatus }),
    );
  }).pipe(Effect.provideContext(context), Effect.withSpan("agentBoard.status"));
});
