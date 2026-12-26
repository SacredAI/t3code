import { TeamsAccount, TeamsError, type TeamsSignInPrompt } from "@t3tools/contracts/teams";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const SECRET_NAME = "teams-sign-in";
/**
 * Microsoft Graph Command Line Tools, the public app `Connect-MgGraph` signs in with, so an
 * organization needs no registration of its own. Its tokens carry every permission the
 * organization ever granted that app, not only `SCOPE`: never let one leave this folder.
 */
const CLIENT_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e";
const AUTHORITY = "https://login.microsoftonline.com/organizations/oauth2/v2.0";
const REQUEST_TIMEOUT = Duration.seconds(15);
// Refresh ahead of expiry so a token never lapses between the check and a slow request.
const REFRESH_MARGIN_MS = Duration.toMillis(Duration.minutes(5));
// Reading channel messages also takes ChannelMessage.Read.All. Asking for it here would stop everyone
// at "Need admin approval", and a token carries it anyway once an administrator has granted it.
const SCOPE = [
  "openid profile offline_access",
  ...[
    "Chat.ReadWrite",
    "ChatMessage.Send",
    "Files.ReadWrite",
    "Team.ReadBasic.All",
    "Channel.ReadBasic.All",
  ].map((permission) => `https://graph.microsoft.com/${permission}`),
].join(" ");
// The audience ends in a slash, so this has two. An administrator has to approve it once.
const WORKFLOW_SCOPE = "openid offline_access https://service.flow.microsoft.com//User";

const Session = Schema.Struct({
  accessToken: Schema.String,
  expiresAt: Schema.Number,
  refreshToken: Schema.String,
  userId: Schema.String,
  account: TeamsAccount,
});
type Session = typeof Session.Type;
const SessionJson = Schema.fromJsonString(Session);
const decodeSession = Schema.decodeUnknownOption(SessionJson);
const encodeSession = Schema.encodeSync(SessionJson);

const Refusal = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optional(Schema.String),
});
const DeviceCodeResponse = Schema.Union([
  Schema.Struct({
    device_code: Schema.String,
    user_code: Schema.String,
    verification_uri: Schema.String,
    expires_in: Schema.Number,
    interval: Schema.Number,
  }),
  Refusal,
]);
const TokenGrant = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Number,
  refresh_token: Schema.String,
  id_token: Schema.optional(Schema.String),
});
const TokenResponse = Schema.Union([TokenGrant, Refusal]);

const IdTokenClaims = Schema.fromJsonString(
  Schema.Struct({
    oid: Schema.String,
    name: Schema.optional(Schema.String),
    preferred_username: Schema.optional(Schema.String),
  }),
);
const decodeClaims = Schema.decodeUnknownOption(IdTokenClaims);

/** Who signed in. The token comes straight from Microsoft over TLS, so its signature adds nothing. */
const identityOf = (idToken: string | undefined) =>
  Option.fromUndefinedOr(idToken?.split(".")[1]).pipe(
    Option.flatMap((payload) => Result.getSuccess(Base64Url.decodeString(payload))),
    Option.flatMap(decodeClaims),
    Option.map(({ oid, name, preferred_username: email }) => ({
      userId: oid,
      account: { name: name ?? email ?? "", email: email ?? "" },
    })),
  );

/** Microsoft's own reason, such as `AADSTS7000218: …`, without the trace ids after it. */
const refusalReason = ({ error, error_description }: typeof Refusal.Type) =>
  (error_description ?? error).split(/\s+Trace ID:/)[0]!.slice(0, 300);

const signedOut = new TeamsError({
  reason: "signed-out",
  detail: "Microsoft Teams is not signed in on this machine. Sign in under Settings → Tools.",
});

const unreachable = (cause: unknown) =>
  new TeamsError({
    reason: "unreachable",
    detail: "Could not reach Microsoft's sign-in service.",
    cause,
  });

const storageFailed = (cause: unknown) =>
  new TeamsError({
    reason: "refused",
    detail: "This machine could not read or save the Teams sign-in.",
    cause,
  });

export interface TeamsAccess {
  readonly accessToken: string;
  /** The signed-in user's Microsoft Entra object id. */
  readonly userId: string;
  readonly account: TeamsAccount;
}

/** Signs this environment in to Microsoft with a device code, and keeps the sign-in fresh. */
export class TeamsSignIn extends Context.Service<
  TeamsSignIn,
  {
    readonly account: Effect.Effect<TeamsAccount | null, TeamsError>;
    readonly access: Effect.Effect<TeamsAccess, TeamsError>;
    /** For a workflow that only the organization may call. It opens Power Automate, not chats. */
    readonly workflowToken: Effect.Effect<string, TeamsError>;
    readonly start: Effect.Effect<TeamsSignInPrompt, TeamsError>;
    /** Resolves once the sign-in `start` began is saved. */
    readonly wait: Effect.Effect<TeamsAccount, TeamsError>;
    readonly cancel: Effect.Effect<void>;
    readonly signOut: Effect.Effect<void, TeamsError>;
  }
>()("t3/teams/TeamsSignIn") {}

interface PendingSignIn {
  readonly done: Deferred.Deferred<TeamsAccount, TeamsError>;
  readonly fiber: Fiber.Fiber<void>;
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const scope = yield* Effect.scope;
  // Every read and write of the session goes through it, so a refresh never revives a sign-out.
  const sessionLock = yield* Semaphore.make(1);
  const pending = yield* Ref.make<PendingSignIn | undefined>(undefined);

  const readSession = secrets
    .get(SECRET_NAME)
    .pipe(
      Effect.map(Option.flatMap((bytes) => decodeSession(new TextDecoder().decode(bytes)))),
      Effect.mapError(storageFailed),
    );

  const writeSession = (session: Session) =>
    secrets
      .set(SECRET_NAME, new TextEncoder().encode(encodeSession(session)))
      .pipe(Effect.mapError(storageFailed));

  // Microsoft answers a refusal with HTTP 400 and the reason in the body, so status is not checked.
  const post = Effect.fn("TeamsSignIn.post")(function* <S extends Schema.Top>(
    path: "devicecode" | "token",
    body: Record<string, string>,
    schema: S,
  ) {
    return yield* httpClient
      .execute(
        HttpClientRequest.post(`${AUTHORITY}/${path}`).pipe(
          HttpClientRequest.bodyUrlParams({ client_id: CLIENT_ID, ...body }),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(unreachable),
      );
  });

  const refresh = Effect.fn("TeamsSignIn.refresh")(function* (session: Session) {
    const answer = yield* post(
      "token",
      { grant_type: "refresh_token", refresh_token: session.refreshToken, scope: SCOPE },
      TokenResponse,
    );
    if ("error" in answer) {
      if (answer.error !== "invalid_grant" && answer.error !== "interaction_required") {
        return yield* new TeamsError({
          reason: "refused",
          detail: `Microsoft did not renew the Teams sign-in: ${refusalReason(answer)}`,
        });
      }
      // Final: the sign-in expired, was revoked, or needs the user again.
      yield* secrets.remove(SECRET_NAME).pipe(Effect.mapError(storageFailed));
      return yield* signedOut;
    }
    const next: Session = {
      ...session,
      accessToken: answer.access_token,
      refreshToken: answer.refresh_token,
      expiresAt: (yield* Clock.currentTimeMillis) + answer.expires_in * 1_000,
    };
    yield* writeSession(next);
    return next;
  });

  const workflowToken = sessionLock.withPermits(1)(
    Effect.gen(function* () {
      const stored = yield* readSession;
      if (Option.isNone(stored)) return yield* signedOut;
      const answer = yield* post(
        "token",
        {
          grant_type: "refresh_token",
          refresh_token: stored.value.refreshToken,
          scope: WORKFLOW_SCOPE,
        },
        TokenResponse,
      );
      // Here `invalid_grant` can mean only a missing approval, so the sign-in to Teams stays.
      if ("error" in answer) {
        return yield* new TeamsError({
          reason: "refused",
          detail: `Microsoft did not allow the Teams workflow: ${refusalReason(answer)}`,
        });
      }
      yield* writeSession({ ...stored.value, refreshToken: answer.refresh_token });
      return answer.access_token;
    }),
  );

  const access = sessionLock.withPermits(1)(
    Effect.gen(function* () {
      const stored = yield* readSession;
      if (Option.isNone(stored)) return yield* signedOut;
      const now = yield* Clock.currentTimeMillis;
      const session =
        now < stored.value.expiresAt - REFRESH_MARGIN_MS
          ? stored.value
          : yield* refresh(stored.value);
      return {
        accessToken: session.accessToken,
        userId: session.userId,
        account: session.account,
      };
    }),
  );

  const poll = Effect.fn("TeamsSignIn.poll")(function* (
    code: { readonly deviceCode: string; readonly expiresAt: number; readonly interval: number },
    done: Deferred.Deferred<TeamsAccount, TeamsError>,
  ) {
    let interval = code.interval;
    while (true) {
      yield* Effect.sleep(Duration.seconds(interval));
      if ((yield* Clock.currentTimeMillis) >= code.expiresAt) {
        return yield* new TeamsError({
          reason: "expired",
          detail: "The sign-in code expired. Start again.",
        });
      }
      const polled = yield* post(
        "token",
        {
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: code.deviceCode,
        },
        TokenResponse,
      ).pipe(Effect.option);
      // A dropped poll is retried on the next tick; the code stays valid until it expires.
      if (Option.isNone(polled)) continue;
      const answer = polled.value;
      if ("error" in answer) {
        if (answer.error === "authorization_pending") continue;
        if (answer.error === "slow_down") {
          interval += 5;
          continue;
        }
        return yield* answer.error === "authorization_declined"
          ? new TeamsError({ reason: "denied", detail: "The sign-in was declined at Microsoft." })
          : answer.error === "expired_token"
            ? new TeamsError({
                reason: "expired",
                detail: "The sign-in code expired. Start again.",
              })
            : new TeamsError({
                reason: "refused",
                detail: `Microsoft refused the sign-in: ${refusalReason(answer)}`,
              });
      }
      const identity = identityOf(answer.id_token);
      if (Option.isNone(identity)) {
        return yield* new TeamsError({
          reason: "refused",
          detail: "Microsoft did not say who signed in.",
        });
      }
      const session: Session = {
        accessToken: answer.access_token,
        refreshToken: answer.refresh_token,
        expiresAt: (yield* Clock.currentTimeMillis) + answer.expires_in * 1_000,
        ...identity.value,
      };
      // Saved and reported together, so a cancel cannot report failure for a saved sign-in.
      return yield* sessionLock
        .withPermits(1)(writeSession(session))
        .pipe(
          Effect.andThen(Deferred.succeed(done, session.account)),
          Effect.asVoid,
          Effect.uninterruptible,
        );
    }
  });

  const endPending = Effect.fn("TeamsSignIn.endPending")(function* (detail: string) {
    const current = yield* Ref.getAndSet(pending, undefined);
    if (current === undefined) return;
    yield* Fiber.interrupt(current.fiber);
    yield* Deferred.fail(current.done, new TeamsError({ reason: "cancelled", detail }));
  }, Effect.uninterruptible);

  const start = Effect.gen(function* () {
    const code = yield* post("devicecode", { scope: SCOPE }, DeviceCodeResponse);
    if ("error" in code) {
      return yield* new TeamsError({
        reason: "refused",
        detail: `Microsoft would not start the sign-in: ${refusalReason(code)}`,
      });
    }
    yield* endPending("A newer sign-in replaced this one.");
    const expiresAt = (yield* Clock.currentTimeMillis) + code.expires_in * 1_000;
    const done = yield* Deferred.make<TeamsAccount, TeamsError>();
    const fiber = yield* poll(
      { deviceCode: code.device_code, expiresAt, interval: code.interval },
      done,
    ).pipe(
      Effect.catch((error) => Deferred.fail(done, error)),
      Effect.asVoid,
      Effect.forkIn(scope),
    );
    yield* Ref.set(pending, { done, fiber });
    return { userCode: code.user_code, verificationUri: code.verification_uri, expiresAt };
  });

  return TeamsSignIn.of({
    account: sessionLock
      .withPermits(1)(readSession)
      .pipe(
        Effect.map(Option.match({ onNone: () => null, onSome: ({ account }) => account })),
        Effect.withSpan("TeamsSignIn.account"),
      ),
    access: access.pipe(Effect.withSpan("TeamsSignIn.access")),
    workflowToken: workflowToken.pipe(Effect.withSpan("TeamsSignIn.workflowToken")),
    start: start.pipe(Effect.withSpan("TeamsSignIn.start")),
    wait: Ref.get(pending).pipe(
      Effect.flatMap((current) =>
        current === undefined
          ? Effect.fail(
              new TeamsError({
                reason: "not-started",
                detail: "No sign-in is in progress. Start again.",
              }),
            )
          : Deferred.await(current.done),
      ),
      Effect.withSpan("TeamsSignIn.wait"),
    ),
    cancel: endPending("The sign-in was cancelled."),
    signOut: endPending("The sign-in was cancelled.").pipe(
      Effect.andThen(sessionLock.withPermits(1)(secrets.remove(SECRET_NAME))),
      Effect.mapError(storageFailed),
      Effect.withSpan("TeamsSignIn.signOut"),
    ),
  });
});

export const layer = Layer.effect(TeamsSignIn, make);
