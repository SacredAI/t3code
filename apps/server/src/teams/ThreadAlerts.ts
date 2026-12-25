import {
  CommandId,
  type EnvironmentId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type TeamsAlert, TeamsAlertAnswers, TeamsAlertSent } from "@t3tools/contracts/teams";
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
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import {
  makeAgentAwarenessPublishWorker,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { alertAnswers } from "./alertCard.ts";
import * as TeamsAlerts from "./TeamsAlerts.ts";
import { threadAlertText } from "./threadAlert.ts";

const SECRET_NAME = "teams-alerts-sent";
// Time for the user to act where they already are, or for the wait to pass by itself.
const GRACE = Duration.toMillis(Duration.minutes(1));
const FIRST_RETRY = Duration.toMillis(Duration.seconds(10));
const LAST_RETRY = Duration.toMillis(Duration.minutes(5));
const READ_ANSWERS_EVERY = Duration.seconds(15);

const SentAlert = Schema.Struct({
  alertId: Schema.String,
  threadId: ThreadId,
  waitId: Schema.String,
  sentAt: Schema.String,
  /** True while this card still waits for the user to press Send in Teams. */
  awaitingAnswer: Schema.Boolean,
});
type SentAlert = typeof SentAlert.Type;
const SentAlertsJson = Schema.fromJsonString(Schema.Array(SentAlert));
const decodeSent = Schema.decodeUnknownOption(SentAlertsJson);
const encodeSent = Schema.encodeSync(SentAlertsJson);

/**
 * Tells the user in Microsoft Teams when a thread here is stuck on them, and brings back answers
 * they send from the card. The machine in `teams.sendFrom` sends and reads; this one asks it, so
 * that machine needs no link back.
 */
export class ThreadAlerts extends Context.Service<
  ThreadAlerts,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/teams/ThreadAlerts") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const peerLinks = yield* Effect.serviceOption(PeerLinks.PeerLinks);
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
  const triedAnswers = new Set<string>();

  const sendFrom = settings.getSettings.pipe(Effect.map(({ teams }) => teams.sendFrom));
  // T3 Code asks, not an agent, so no agent's modes narrow the link.
  const limits = { runtimeMode: "full-access", interactionMode: "default" } as const;

  const hasFullAccessLink = Effect.fnUntraced(function* (from: EnvironmentId) {
    if (Option.isNone(peerLinks)) return true;
    const link = yield* peerLinks.value.get(from).pipe(Effect.orElseSucceed(() => Option.none()));
    const now = yield* DateTime.now;
    return Option.exists(
      link,
      ({ access, expiresAt }) => access === "full-access" && DateTime.isGreaterThan(expiresAt, now),
    );
  });

  const send = Effect.fn("ThreadAlerts.send")(function* (alert: TeamsAlert) {
    const from = yield* sendFrom;
    if (from === null) return false;
    if (from === here) return yield* alerts.send(alert);
    if (!(yield* hasFullAccessLink(from))) return false;
    const answer = yield* peers.call({
      environmentId: from,
      tool: "teams_alert",
      arguments: alert,
      limits,
      success: TeamsAlertSent,
    });
    return answer.sent;
  });

  const readAnswers = Effect.fn("ThreadAlerts.readAnswers")(function* (
    input: Parameters<typeof alerts.answers>[0],
  ) {
    const from = yield* sendFrom;
    if (from === null) return [];
    if (from === here) return yield* alerts.answers(input);
    if (!(yield* hasFullAccessLink(from))) return [];
    const answer = yield* peers.call({
      environmentId: from,
      tool: "teams_alert_answers",
      arguments: { ...input },
      limits,
      success: TeamsAlertAnswers,
    });
    return answer.answers;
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
    const body = threadAlertText(wait, wait.title, yield* requestItem(threadId, wait));
    const outcome = yield* send({
      id: current.alertId,
      ...body,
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
    if (!outcome) {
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
        sentAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
        awaitingAnswer: body.questions.length > 0,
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

  const stopAwaiting = (alertId: string) =>
    setSent(
      sent.map((entry) =>
        entry.alertId === alertId ? { ...entry, awaitingAnswer: false } : entry,
      ),
    );

  const handleAnswer = Effect.fn("ThreadAlerts.handleAnswer")(function* (
    alert: SentAlert,
    inputs: Readonly<Record<string, string>>,
  ) {
    const commandId = CommandId.make(`teams-answer:${alert.alertId}`);
    if (triedAnswers.has(alert.alertId) || (yield* threads.hasReceipt(commandId))) {
      yield* stopAwaiting(alert.alertId);
      return;
    }
    const { runtimeRequests, turnItems } = yield* threads.getThreadRecords(
      alert.threadId,
      ["runtimeRequests", "turnItems"],
      {
        runtimeRequestStatuses: ["pending"],
        turnItemRequestIds: [RuntimeRequestId.make(alert.waitId)],
      },
    );
    triedAnswers.add(alert.alertId);
    const request = runtimeRequests.find(({ id }) => id === alert.waitId);
    const question = turnItems.find((item) => item.type === "user_input_request");
    if (request?.kind !== "user_input" || question === undefined) {
      yield* stopAwaiting(alert.alertId);
      return;
    }
    const answers = alertAnswers(question.questions, inputs);
    if (answers === null) {
      yield* stopAwaiting(alert.alertId);
      // Teams replaced the previous card on Send, so resend it with its inputs.
      const alertId = yield* random.uuidV4();
      const title = (yield* waitOf(alert.threadId))?.title;
      const sentAgain = yield* send({
        id: alertId,
        title: title === undefined ? "Answer needed" : `Answer needed: ${title}`,
        message: "Some required questions were left blank. Fill them in and press Send.",
        questions: question.questions,
        threadUrl: threadUrl(alert.threadId),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not resend an incomplete Teams alert", { alert, error }).pipe(
            Effect.as(false),
          ),
        ),
      );
      if (!sentAgain) return;
      const sentAt = DateTime.formatIso(yield* DateTime.now);
      yield* setSent([...sent, { ...alert, alertId, sentAt, awaitingAnswer: true }]);
      return;
    }
    const problem = yield* threads
      .dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId: alert.threadId,
        requestId: request.id,
        answers,
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.as(undefined),
        Effect.catch((error) =>
          Effect.logWarning("Could not pass on a Teams answer", { alert, error }).pipe(
            Effect.as(error.message),
          ),
        ),
      );
    yield* stopAwaiting(alert.alertId);
    if (problem === undefined) return;
    yield* send({
      id: yield* random.uuidV4(),
      title: "Could not send your answer",
      message: `T3 Code could not pass it on: ${problem}`,
      questions: [],
      threadUrl: threadUrl(alert.threadId),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not report a Teams answer error", { alert, error }),
      ),
    );
  });

  const followSent = Effect.fnUntraced(function* () {
    if (sent.length === 0) return;
    const over = new Set<SentAlert>();
    for (const alert of sent) {
      // While its wait lasts, it is why no second alert goes out.
      if ((yield* waitOf(alert.threadId))?.id !== alert.waitId) {
        over.add(alert);
        triedAnswers.delete(alert.alertId);
      }
    }
    if (over.size > 0) yield* setSent(sent.filter((alert) => !over.has(alert)));

    const open = sent.filter(({ awaitingAnswer }) => awaitingAnswer);
    if (open.length === 0) return;
    const answers = yield* readAnswers({
      alertIds: open.map(({ alertId }) => alertId),
      since: open.map(({ sentAt }) => sentAt).reduce((a, b) => (a < b ? a : b)),
    });
    for (const answer of answers) {
      const alert = open.find(({ alertId }) => alertId === answer.alertId);
      if (alert !== undefined) yield* handleAnswer(alert, answer.inputs);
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
      Effect.sleep(READ_ANSWERS_EVERY).pipe(
        Effect.andThen(followSent()),
        Effect.catchCause((cause) => Effect.logWarning("Could not read Teams answers", { cause })),
        Effect.forever,
      ),
    );
  });

  return ThreadAlerts.of({ start });
});

export const layer = Layer.effect(ThreadAlerts, make);
