import { CommandId, MessageId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TeamsAlert, TeamsAlertReplies, TeamsAlertsSent } from "@t3tools/contracts/teams";
import { type ThreadUserWait, threadUserWait } from "@t3tools/shared/agentAwareness";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { hostedAppUrlConfig } from "../cloud/publicConfig.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import {
  makeAgentAwarenessPublishWorker,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import { answersFromReply, threadAlertText } from "./threadAlert.ts";

const SECRET_NAME = "teams-alerts-sent";
// Time for the user to act where they already are, or for the wait to pass by itself.
const GRACE = Duration.toMillis(Duration.minutes(1));
const FIRST_RETRY = Duration.toMillis(Duration.seconds(10));
const LAST_RETRY = Duration.toMillis(Duration.minutes(5));
const READ_REPLIES_EVERY = Duration.seconds(30);
// A reply can come after the thread went on. It then goes there as a message.
const FOLLOW_FOR = Duration.days(1);

const SentAlert = Schema.Struct({
  alertId: Schema.String,
  threadId: ThreadId,
  waitId: Schema.String,
  kind: Schema.Literals(["question", "approval", "card", "action"]),
  sentAt: Schema.String,
  /** Whether the machine that sent it can read replies. */
  replies: Schema.Boolean,
});
type SentAlert = typeof SentAlert.Type;
const SentAlertsJson = Schema.fromJsonString(Schema.Array(SentAlert));
const decodeSent = Schema.decodeUnknownOption(SentAlertsJson);
const encodeSent = Schema.encodeSync(SentAlertsJson);

/**
 * Tells the user in Microsoft Teams when a thread here is stuck on them, and brings back what they
 * reply. The machine in `teams.sendFrom` sends and reads; this one asks it, so that machine needs no
 * link back.
 */
export class ThreadAlerts extends Context.Service<
  ThreadAlerts,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/teams/ThreadAlerts") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const alerts = yield* TeamsAlerts.TeamsAlerts;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const scope = yield* Effect.scope;
  const hostedAppUrl = yield* hostedAppUrlConfig.pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Teams alerts link to app.t3.codes", { cause }).pipe(
        Effect.as(DEFAULT_HOSTED_APP_URL),
      ),
    ),
  );

  let sent: ReadonlyArray<SentAlert> = yield* secrets.get(SECRET_NAME).pipe(
    Effect.map(Option.flatMap((bytes) => decodeSent(new TextDecoder().decode(bytes)))),
    Effect.map(Option.getOrElse((): ReadonlyArray<SentAlert> => [])),
    Effect.catch((error) =>
      Effect.logWarning("Could not read which Teams alerts were sent", error).pipe(Effect.as([])),
    ),
  );
  const saving = yield* Semaphore.make(1);
  const setSent = (next: ReadonlyArray<SentAlert>) => {
    sent = next;
    return saving.withPermits(1)(
      Effect.suspend(() => secrets.set(SECRET_NAME, new TextEncoder().encode(encodeSent(sent)))),
    );
  };

  /** Waits no alert went out for yet. */
  const waiting = new Map<
    ThreadId,
    { readonly waitId: string; readonly alertId: string; due: number; retry: number }
  >();
  const triedReplies = new Set<string>();

  const sendFrom = settings.getSettings.pipe(Effect.map(({ teams }) => teams.sendFrom));
  // T3 Code asks, not an agent, so no agent's modes narrow the link.
  const limits = { runtimeMode: "full-access", interactionMode: "default" } as const;

  const send = Effect.fn("ThreadAlerts.send")(function* (alert: TeamsAlert) {
    const from = yield* sendFrom;
    if (from === null) return null;
    if (from === here) return yield* alerts.send(alert);
    const answer = yield* peers.call({
      environmentId: from,
      tool: "teams_alert",
      arguments: alert,
      limits,
      success: TeamsAlertsSent,
    });
    return answer.alerts;
  });

  const readReplies = Effect.fn("ThreadAlerts.readReplies")(function* (
    input: Parameters<typeof alerts.replies>[0],
  ) {
    const from = yield* sendFrom;
    if (from === null) return [];
    if (from === here) return yield* alerts.replies(input);
    const answer = yield* peers.call({
      environmentId: from,
      tool: "teams_alert_replies",
      arguments: { ...input },
      limits,
      success: TeamsAlertReplies,
    });
    return answer.replies;
  });

  const threadUrl = (threadId: ThreadId) =>
    hostedThreadLink({ environmentId: here, threadId }, hostedAppUrl);

  const waitOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [thread] = (yield* threads.getAgentAwarenessSnapshot(threadId)).threads;
    if (thread === undefined || thread.archivedAt !== null) return undefined;
    const wait = threadUserWait(thread);
    return wait === null ? undefined : { ...wait, title: thread.title };
  });

  const requestItem = Effect.fnUntraced(function* (threadId: ThreadId, wait: ThreadUserWait) {
    if (wait.kind === "action") return undefined;
    const { turnItems } = yield* threads.getThreadRecords(
      threadId,
      ["turnItems"],
      wait.kind === "card"
        ? { turnItemTypes: ["secret_request", "link_request"] }
        : { turnItemRequestIds: [RuntimeRequestId.make(wait.id)] },
    );
    return turnItems.find((item) => wait.kind !== "card" || item.id === wait.id);
  });

  let checkLater: (threadId: ThreadId, delay: number) => Effect.Effect<void> = () => Effect.void;

  const check = Effect.fn("ThreadAlerts.check")(function* (threadId: ThreadId) {
    if ((yield* sendFrom) === null) return;
    const wait = yield* waitOf(threadId);
    if (wait === undefined) {
      waiting.delete(threadId);
      return;
    }
    if (sent.some((alert) => alert.threadId === threadId && alert.waitId === wait.id)) return;
    const now = yield* Clock.currentTimeMillis;
    const current = waiting.get(threadId);
    if (current?.waitId !== wait.id) {
      waiting.set(threadId, {
        waitId: wait.id,
        alertId: yield* random.uuidV4(),
        due: now + GRACE,
        retry: FIRST_RETRY,
      });
      return yield* checkLater(threadId, GRACE);
    }
    if (now < current.due) return;
    const outcome = yield* send({
      id: current.alertId,
      ...threadAlertText(wait, wait.title, yield* requestItem(threadId, wait)),
      threadUrl: threadUrl(threadId),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not send a Teams alert", { threadId, error }).pipe(
          Effect.as("failed" as const),
        ),
      ),
    );
    if (outcome === "failed") {
      const delay = current.retry;
      current.due = now + delay;
      current.retry = Math.min(delay * 2, LAST_RETRY);
      return yield* checkLater(threadId, delay);
    }
    if (outcome === null) {
      // Alerts are off there. Turning them on is for the next wait.
      current.due = Number.POSITIVE_INFINITY;
      return;
    }
    waiting.delete(threadId);
    yield* setSent([
      ...sent,
      {
        alertId: current.alertId,
        threadId,
        waitId: wait.id,
        kind: wait.kind,
        sentAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
        replies: outcome.replies,
      },
    ]);
  });

  const worker = yield* makeAgentAwarenessPublishWorker((threadId) =>
    check(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Checking a thread for a Teams alert failed", { threadId, cause }),
      ),
    ),
  );
  checkLater = (threadId, delay) =>
    Effect.sleep(delay).pipe(
      Effect.andThen(worker.enqueue(threadId)),
      Effect.forkIn(scope),
      Effect.asVoid,
    );

  /** Hands a reply to its thread. Answers what the user has to do about it, if anything. */
  const deliver = Effect.fn("ThreadAlerts.deliver")(function* (
    { threadId, waitId, kind }: SentAlert,
    text: string,
    commandId: CommandId,
  ) {
    // What they typed may be the very secret, which must not become a message to an agent.
    if (kind === "card") return "T3 Code did not pass it on. Use the card in the thread.";
    const { thread, runtimeRequests, turnItems } = yield* threads.getThreadRecords(
      threadId,
      ["runtimeRequests", "turnItems"],
      {
        runtimeRequestStatuses: ["pending"],
        turnItemRequestIds: [RuntimeRequestId.make(waitId)],
      },
    );
    const request = runtimeRequests.find(({ id }) => id === waitId);
    const question = turnItems.find((item) => item.type === "user_input_request");
    if (request?.kind === "user_input" && question !== undefined) {
      const answer = answersFromReply(question.questions, text);
      if ("problem" in answer) return answer.problem;
      yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId: request.id,
        answers: answer.answers,
        createdBy: "user",
        creationSource: "server",
      });
      return undefined;
    }
    yield* threads.sendToThread({
      projectId: thread.projectId,
      commandId,
      threadId,
      messageId: MessageId.make(commandId),
      text,
      attachments: [],
      mode: "auto",
      createdBy: "user",
      creationSource: "server",
    });
    // Agents can send Teams messages as the user, so a reply must never approve anything.
    return request === undefined
      ? undefined
      : "The agent got your message, but a reply can't approve anything. Approve it in the thread.";
  });

  const handleReply = Effect.fn("ThreadAlerts.handleReply")(function* (
    alert: SentAlert,
    { messageId, text }: TeamsAlertReplies["replies"][number],
  ) {
    const commandId = CommandId.make(`teams-reply:${messageId}`);
    if (triedReplies.has(messageId) || (yield* threads.hasReceipt(commandId))) return;
    triedReplies.add(messageId);
    const problem = yield* deliver(alert, text, commandId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not pass on a Teams reply", { alert, error }).pipe(
          Effect.as(`T3 Code could not pass it on: ${error.message}`),
        ),
      ),
    );
    if (problem === undefined) return;
    // An alert of its own, so the user can reply to it with the corrected answer.
    const alertId = yield* random.uuidV4();
    const status = yield* send({
      id: alertId,
      title: "About your reply",
      message: problem,
      threadUrl: threadUrl(alert.threadId),
    });
    if (status === null) return;
    const sentAt = DateTime.formatIso(yield* DateTime.now);
    yield* setSent([...sent, { ...alert, alertId, sentAt, replies: status.replies }]);
  });

  const followSent = Effect.fnUntraced(function* () {
    if (sent.length === 0) return;
    const followedSince = DateTime.formatIso(
      DateTime.subtractDuration(yield* DateTime.now, FOLLOW_FOR),
    );
    const over = new Set<SentAlert>();
    for (const alert of sent) {
      // While its wait lasts, it is why no second alert goes out.
      if (alert.sentAt < followedSince && (yield* waitOf(alert.threadId))?.id !== alert.waitId) {
        over.add(alert);
      }
    }
    if (over.size > 0) yield* setSent(sent.filter((alert) => !over.has(alert)));

    const readable = sent.filter(({ replies }) => replies);
    if (readable.length === 0) return;
    const replies = yield* readReplies({
      alertIds: readable.map(({ alertId }) => alertId),
      since: readable.map(({ sentAt }) => sentAt).reduce((a, b) => (a < b ? a : b)),
    });
    for (const reply of replies) {
      const alert = readable.find(({ alertId }) => alertId === reply.alertId);
      if (alert !== undefined) yield* handleReply(alert, reply);
    }
  });

  const start: ThreadAlerts["Service"]["start"] = Effect.fn("ThreadAlerts.start")(function* () {
    const isForegroundItem = makeForegroundWorkTracker();
    yield* forkParked(
      Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) =>
        shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))
          ? worker.enqueue(event.threadId)
          : Effect.void,
      ).pipe(Effect.catchCause((cause) => Effect.logWarning("Teams alerts stopped", { cause }))),
    );
    // Cards and async questions outlive a restart.
    yield* forkParked(
      Effect.gen(function* () {
        if ((yield* sendFrom) === null) return;
        const { threads: active } = yield* threads.getAgentAwarenessSnapshot(undefined, {
          completedAfter: DateTime.formatIso(yield* DateTime.now),
        });
        yield* Effect.forEach(
          active.filter((thread) => threadUserWait(thread) !== null),
          ({ id }) => worker.enqueue(id),
          { discard: true },
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not look for threads that wait on the user", { cause }),
        ),
      ),
    );
    yield* forkParked(
      Effect.sleep(READ_REPLIES_EVERY).pipe(
        Effect.andThen(followSent()),
        Effect.catchCause((cause) => Effect.logWarning("Could not read Teams replies", { cause })),
        Effect.forever,
      ),
    );
  });

  return ThreadAlerts.of({ start });
});

export const layer = Layer.effect(ThreadAlerts, make);
