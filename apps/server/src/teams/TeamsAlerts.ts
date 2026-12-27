import {
  type TeamsAlert,
  type TeamsAlertAnswers,
  type TeamsAlertAnswersInput,
  TeamsError,
} from "@t3tools/contracts/teams";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { alertRequest, receiptAnswer } from "./alertCard.ts";
import * as Teams from "./Teams.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";

declare const __T3CODE_BUILD_TEAMS_ALERTS_WEBHOOK_URL__: string | undefined;

const SECRET_NAME = "teams-alerts";
// The token sent there acts for the user in Power Automate, so it must not go anywhere else.
const WORKFLOW_HOST = ".api.powerplatform.com";
const SEND_TIMEOUT = Duration.seconds(30);
// A workflow answers before it posts, and Graph shows the message some seconds after that.
const FIND_CHAT_TRIES = 10;
const FIND_CHAT_EVERY = Duration.seconds(3);
// Microsoft dates the messages, and this machine's clock can run ahead of it.
const CLOCK_MARGIN = Duration.minutes(5);

const Webhook = Schema.Struct({
  webhookUrl: Schema.String,
  /** The address of whoever turned alerts on. */
  recipient: Schema.String,
  /** The chat it posts to, where the answers are read. */
  chatId: Schema.String,
});
const WebhookJson = Schema.fromJsonString(Webhook);
const decodeWebhook = Schema.decodeUnknownOption(WebhookJson);
const encodeWebhook = Schema.encodeSync(WebhookJson);

const storageFailed = (cause: unknown) =>
  new TeamsError({
    reason: "refused",
    detail: "This machine could not read or save the Teams alerts webhook.",
    cause,
  });

const isWorkflowUrl = (webhookUrl: string) => {
  const url = URL.parse(webhookUrl);
  return url?.protocol === "https:" && url.hostname.endsWith(WORKFLOW_HOST);
};

const readDefaultWebhookUrl = () => {
  const configured =
    process.env.T3CODE_TEAMS_ALERTS_WEBHOOK_URL?.trim() ||
    (typeof __T3CODE_BUILD_TEAMS_ALERTS_WEBHOOK_URL__ === "undefined"
      ? ""
      : __T3CODE_BUILD_TEAMS_ALERTS_WEBHOOK_URL__.trim());
  return isWorkflowUrl(configured) ? configured : undefined;
};

/**
 * Messages to the user through a Teams workflow, on the machine that is signed in. They need their
 * own sender: Teams does not notify anyone about a message from their own account.
 */
export class TeamsAlerts extends Context.Service<
  TeamsAlerts,
  {
    readonly isOn: Effect.Effect<boolean, TeamsError>;
    readonly inbox: Effect.Effect<
      { readonly chatId: string; readonly recipient: string } | undefined,
      TeamsError
    >;
    readonly hasDefaultWebhook: boolean;
    /** Sends the signed-in user a first message, and fails unless it arrives. */
    readonly turnOn: (webhookUrl?: string) => Effect.Effect<void, TeamsError>;
    readonly turnOff: Effect.Effect<void, TeamsError>;
    /** Sends an alert once, or answers false while alerts are off. */
    readonly send: (alert: TeamsAlert) => Effect.Effect<boolean, TeamsError>;
    /** What the user sent back from these alerts. */
    readonly answers: (
      input: TeamsAlertAnswersInput,
    ) => Effect.Effect<TeamsAlertAnswers["answers"], TeamsError>;
  }
>()("t3/teams/TeamsAlerts") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const teams = yield* Teams.Teams;
  const signIn = yield* TeamsSignIn.TeamsSignIn;
  const defaultWebhookUrl = readDefaultWebhookUrl();
  // A linked machine that lost the answer sends the same alert again.
  const sent = new Set<string>();

  const stored = secrets
    .get(SECRET_NAME)
    .pipe(
      Effect.map(Option.flatMap((bytes) => decodeWebhook(new TextDecoder().decode(bytes)))),
      Effect.mapError(storageFailed),
    );

  const post = Effect.fn("TeamsAlerts.post")(function* (
    { webhookUrl, recipient }: Pick<typeof Webhook.Type, "webhookUrl" | "recipient">,
    alert: TeamsAlert,
  ) {
    const token = yield* signIn.workflowToken;
    const answer = yield* httpClient
      .execute(
        HttpClientRequest.post(webhookUrl).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe(alertRequest(alert, recipient)),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new TeamsError({
              reason: "unreachable",
              detail: "Could not reach the Teams workflow.",
              cause,
            }),
        ),
        Effect.timeoutOption(SEND_TIMEOUT),
      );
    // It has the message by now, so sending it again could post it twice.
    if (Option.isNone(answer)) return yield* Effect.logWarning("The Teams workflow did not answer");
    const { status } = answer.value;
    if (status < 200 || status >= 300) {
      return yield* new TeamsError({
        reason: "refused",
        detail: `The Teams workflow answered HTTP ${status}. Check that it is on and lets any user in your tenant trigger it, then copy its webhook URL again.`,
      });
    }
  });

  const findChat = Effect.fn("TeamsAlerts.findChat")(function* (id: string, since: DateTime.Utc) {
    for (let tries = 0; tries < FIND_CHAT_TRIES; tries += 1) {
      yield* Effect.sleep(FIND_CHAT_EVERY);
      const chatId = yield* teams.chatWithCard(id, since);
      if (chatId !== undefined) return chatId;
    }
    return yield* new TeamsError({
      reason: "refused",
      detail:
        "The Teams workflow took the message, but it did not arrive. The workflow's run history in Power Automate shows why.",
    });
  });

  return TeamsAlerts.of({
    isOn: stored.pipe(Effect.map(Option.isSome), Effect.withSpan("TeamsAlerts.isOn")),
    inbox: stored.pipe(
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: ({ chatId, recipient }) => ({ chatId, recipient }),
        }),
      ),
    ),
    hasDefaultWebhook: defaultWebhookUrl !== undefined,
    turnOn: Effect.fn("TeamsAlerts.turnOn")(function* (webhookUrl) {
      const targetUrl = webhookUrl ?? defaultWebhookUrl;
      if (targetUrl === undefined || !isWorkflowUrl(targetUrl)) {
        return yield* new TeamsError({
          reason: "refused",
          detail: "That is not a Power Automate webhook URL. Copy it from the workflow's trigger.",
        });
      }
      const { account } = yield* signIn.access;
      const to = { webhookUrl: targetUrl, recipient: account.email };
      const id = yield* random.uuidV4();
      const since = DateTime.subtractDuration(yield* DateTime.now, CLOCK_MARGIN);
      yield* post(to, {
        id,
        title: "T3 Code alerts are on",
        message: "You get a message here when an agent is stuck until you act.",
        questions: [],
      });
      const webhook = { ...to, chatId: yield* findChat(id, since) };
      yield* secrets
        .set(SECRET_NAME, new TextEncoder().encode(encodeWebhook(webhook)))
        .pipe(Effect.mapError(storageFailed));
    }),
    turnOff: secrets
      .remove(SECRET_NAME)
      .pipe(Effect.mapError(storageFailed), Effect.withSpan("TeamsAlerts.turnOff")),
    send: Effect.fn("TeamsAlerts.send")(function* (alert) {
      const webhook = Option.getOrUndefined(yield* stored);
      if (webhook === undefined) return false;
      if (!sent.has(alert.id)) {
        yield* post(webhook, alert);
        sent.add(alert.id);
      }
      return true;
    }),
    answers: Effect.fn("TeamsAlerts.answers")(function* ({ alertIds, since: oldest }) {
      const webhook = Option.getOrUndefined(yield* stored);
      const since = Option.getOrUndefined(Option.map(DateTime.make(oldest), DateTime.toUtc));
      if (webhook === undefined || since === undefined) return [];
      const cards = yield* teams.appCards(
        webhook.chatId,
        DateTime.subtractDuration(since, CLOCK_MARGIN),
      );
      return cards
        .flatMap((card) => receiptAnswer(card) ?? [])
        .filter(({ alertId }) => alertIds.includes(alertId))
        .toReversed();
    }),
  });
});

export const layer = Layer.effect(TeamsAlerts, make);
