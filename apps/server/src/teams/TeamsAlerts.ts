import {
  type TeamsAlert,
  type TeamsAlertReplies,
  type TeamsAlertRepliesInput,
  type TeamsAlertsStatus,
  TeamsError,
} from "@t3tools/contracts/teams";
import { teamsWebhookCard } from "@t3tools/shared/teamsMessage";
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
import * as Teams from "./Teams.ts";
import * as TeamsSignIn from "./TeamsSignIn.ts";

const SECRET_NAME = "teams-alerts";
// The token sent there acts for the user in Power Automate, so it must not go anywhere else.
const WORKFLOW_HOST = ".api.powerplatform.com";
const SEND_TIMEOUT = Duration.seconds(30);
// A workflow answers before it posts, and Graph shows the message some seconds after that.
const FIND_CHAT_TRIES = 10;
const FIND_CHAT_EVERY = Duration.seconds(3);
// Microsoft dates the messages, and this machine's clock can run ahead of it.
const CLOCK_MARGIN = Duration.minutes(5);
const HOW_TO_REPLY_ID = "t3-how-to-reply";

const Webhook = Schema.Struct({
  webhookUrl: Schema.String,
  /** The address of whoever turned alerts on. */
  recipient: Schema.String,
  /** The chat it posts to, or null when Graph did not show it to the signed-in user. */
  chatId: Schema.NullOr(Schema.String),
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

const statusOf = ({ chatId }: typeof Webhook.Type): TeamsAlertsStatus => ({
  replies: chatId !== null,
});

/**
 * Messages to the user through a Teams workflow, on the machine that is signed in. They need their
 * own sender: Teams does not notify anyone about a message from their own account.
 */
export class TeamsAlerts extends Context.Service<
  TeamsAlerts,
  {
    readonly status: Effect.Effect<TeamsAlertsStatus | null, TeamsError>;
    /** Sends the signed-in user a first message, and looks for the chat it arrives in so replies can be read there. */
    readonly turnOn: (webhookUrl: string) => Effect.Effect<TeamsAlertsStatus, TeamsError>;
    readonly turnOff: Effect.Effect<void, TeamsError>;
    /** Sends an alert once, or answers null while alerts are off. */
    readonly send: (alert: TeamsAlert) => Effect.Effect<TeamsAlertsStatus | null, TeamsError>;
    /** What the user wrote to these alerts with Teams' own Reply. */
    readonly replies: (
      input: TeamsAlertRepliesInput,
    ) => Effect.Effect<TeamsAlertReplies["replies"], TeamsError>;
  }
>()("t3/teams/TeamsAlerts") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const teams = yield* Teams.Teams;
  const signIn = yield* TeamsSignIn.TeamsSignIn;
  // A linked machine that lost the answer sends the same alert again.
  const sent = new Set<string>();
  const toldHowToReply = new Set<string>();

  const stored = secrets
    .get(SECRET_NAME)
    .pipe(
      Effect.map(Option.flatMap((bytes) => decodeWebhook(new TextDecoder().decode(bytes)))),
      Effect.mapError(storageFailed),
    );

  const post = Effect.fn("TeamsAlerts.post")(function* (
    { webhookUrl, recipient }: Pick<typeof Webhook.Type, "webhookUrl" | "recipient">,
    card: Omit<Parameters<typeof teamsWebhookCard>[0], "recipient">,
  ) {
    const token = yield* signIn.workflowToken;
    const answer = yield* httpClient
      .execute(
        HttpClientRequest.post(webhookUrl).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe(teamsWebhookCard({ ...card, recipient })),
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
    return null;
  });

  return TeamsAlerts.of({
    status: stored.pipe(
      Effect.map(Option.match({ onNone: () => null, onSome: statusOf })),
      Effect.withSpan("TeamsAlerts.status"),
    ),
    turnOn: Effect.fn("TeamsAlerts.turnOn")(function* (webhookUrl) {
      if (!isWorkflowUrl(webhookUrl)) {
        return yield* new TeamsError({
          reason: "refused",
          detail: "That is not a Power Automate webhook URL. Copy it from the workflow's trigger.",
        });
      }
      const { account } = yield* signIn.access;
      const to = { webhookUrl, recipient: account.email };
      const id = yield* random.uuidV4();
      const since = DateTime.subtractDuration(yield* DateTime.now, CLOCK_MARGIN);
      yield* post(to, {
        id,
        title: "T3 Code alerts are on",
        message: "You get a message here when an agent is stuck until you act.",
      });
      const chatId = yield* findChat(id, since).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not look for the Teams alerts chat", error).pipe(
            Effect.as(null),
          ),
        ),
      );
      const webhook = { ...to, chatId };
      yield* secrets
        .set(SECRET_NAME, new TextEncoder().encode(encodeWebhook(webhook)))
        .pipe(Effect.mapError(storageFailed));
      return statusOf(webhook);
    }),
    turnOff: secrets
      .remove(SECRET_NAME)
      .pipe(Effect.mapError(storageFailed), Effect.withSpan("TeamsAlerts.turnOff")),
    send: Effect.fn("TeamsAlerts.send")(function* (alert) {
      const webhook = Option.getOrUndefined(yield* stored);
      if (webhook === undefined) return null;
      if (!sent.has(alert.id)) {
        const { howToReply, message } = alert;
        const howToAnswer = webhook.chatId === null ? "Open the thread to answer." : howToReply;
        yield* post(webhook, {
          ...alert,
          message: howToReply === undefined ? message : `${message}\n${howToAnswer}`,
        });
        sent.add(alert.id);
      }
      return statusOf(webhook);
    }),
    replies: Effect.fn("TeamsAlerts.replies")(function* ({ alertIds, since: oldest }) {
      const webhook = Option.getOrUndefined(yield* stored);
      const since = Option.getOrUndefined(Option.map(DateTime.make(oldest), DateTime.toUtc));
      if (webhook === undefined || webhook.chatId === null || since === undefined) return [];
      const entries = yield* teams.chatEntries(
        webhook.chatId,
        DateTime.subtractDuration(since, CLOCK_MARGIN),
      );
      // Only an app's card counts: anyone in the chat could write an alert's id themselves.
      const alertOf = new Map(
        entries.flatMap(({ id, from, cards }) => {
          const alertId =
            from === "app" ? alertIds.find((candidate) => cards.includes(candidate)) : undefined;
          return alertId === undefined ? [] : [[id, alertId] as const];
        }),
      );
      const written = entries.filter(({ from, text }) => from === "user" && text !== "");

      const [loose] = written.filter(({ quotes }) => quotes.length === 0);
      const answered = entries.some(
        ({ cards, sentAt }) =>
          cards.includes(HOW_TO_REPLY_ID) && loose !== undefined && sentAt > loose.sentAt,
      );
      if (
        loose !== undefined &&
        loose.sentAt >= oldest &&
        !answered &&
        !toldHowToReply.has(loose.id)
      ) {
        toldHowToReply.add(loose.id);
        yield* post(webhook, {
          id: HOW_TO_REPLY_ID,
          title: "Which thread is that for?",
          message:
            "Your message didn't go to an agent. Use Reply on the alert you're answering, then send it again.",
        });
      }

      return written
        .flatMap(({ id, text, quotes }) => {
          const alertId = quotes.flatMap((quoted) => alertOf.get(quoted) ?? [])[0];
          return alertId === undefined ? [] : [{ alertId, messageId: id, text }];
        })
        .toReversed();
    }),
  });
});

export const layer = Layer.effect(TeamsAlerts, make);
