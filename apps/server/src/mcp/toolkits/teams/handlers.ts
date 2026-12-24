import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamsChat } from "@t3tools/contracts/teams";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import type * as Tool from "effect/ai/Tool";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as Settings from "../../../serverSettings.ts";
import * as Teams from "../../../teams/Teams.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TeamsToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const NOT_SENT: Record<Exclude<McpClientInput.Approval, "accepted">, string> = {
  declined: "The user declined, so nothing was sent. Don't send it again unless they ask.",
  unconfirmed:
    "T3 Code has no approval from the user for this message, so nothing was sent. Call this again to ask them.",
  // Never read: the question is this call's answer.
  asked: "Waiting for approval.",
  unavailable: "This agent cannot show the user an approval card, so nothing was sent.",
};

/**
 * Where a call runs. A linked environment's call stays here: it comes from that environment's own
 * handler, which has asked its user. Only a full-access link is trusted to have done so, since its
 * agents already run as this environment's user.
 */
const route = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const settings = yield* Settings.ServerSettingsService;
  const { sendFrom } = (yield* settings.getSettings.pipe(
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
    ),
  )).teams;
  if (sendFrom === null) {
    return yield* refuse("Microsoft Teams is off on this machine. Turn it on in Settings → Tools.");
  }
  if (scope.client !== undefined) {
    if (scope.client.linked !== true || scope.client.access !== "full-access") {
      return yield* refuse("Only the user's own threads can use their Microsoft Teams.");
    }
    if (sendFrom !== scope.environmentId) {
      return yield* refuse(
        "That machine does not send Teams messages itself. Choose the signed-in one in Settings → Tools.",
      );
    }
  }
  return { scope, target: PeerForwarding.remoteTarget(scope, sendFrom) };
});

const forwarded = Effect.fn("TeamsToolkit.forwarded")(function* <
  Name extends keyof typeof TeamsToolkit.tools,
>(name: Name, target: EnvironmentId, params: Tool.Parameters<(typeof TeamsToolkit.tools)[Name]>) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  if (Option.isNone(forwarding)) {
    return yield* refuse("This environment cannot reach linked environments.");
  }
  return yield* forwarding.value.call(scope, TeamsToolkit.tools[name], target, params);
});

const failure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const recipient = ({ type, name, members }: TeamsChat) =>
  // Graph lists at most 25 members of a chat, the user among them.
  type === "oneOnOne"
    ? name
    : `${name} (${members.length >= 24 ? "24 or more" : members.length} other people)`;

export const layer = McpToolAccess.toLayer(TeamsToolkit, {
  teams_chats: McpToolAccess.reads(({ query }) =>
    Effect.gen(function* () {
      const { target } = yield* route;
      if (target !== undefined) return yield* forwarded("teams_chats", target, { query });
      const teams = yield* Teams.Teams;
      return { chats: yield* teams.chats(query ?? "").pipe(Effect.mapError(failure)) };
    }),
  ),
  teams_chat: McpToolAccess.reads(({ chatId }) =>
    Effect.gen(function* () {
      yield* route;
      const teams = yield* Teams.Teams;
      return yield* teams.chat(chatId).pipe(Effect.mapError(failure));
    }),
  ),
  teams_send: McpToolAccess.writes(
    ({ chatId, message }) =>
      Effect.gen(function* () {
        const { scope, target } = yield* route;
        const teams = yield* Teams.Teams;
        const send = teams.send({ chatId, message }).pipe(Effect.mapError(failure));
        if (scope.client !== undefined) {
          const chat = yield* teams.chat(chatId).pipe(Effect.mapError(failure));
          return { sentTo: recipient(chat), ...(yield* send) };
        }
        // The person is asked here, where their thread is: a linked call cannot show a card.
        const chat = yield* target === undefined
          ? teams.chat(chatId).pipe(Effect.mapError(failure))
          : forwarded("teams_chat", target, { chatId });
        const crypto = yield* Digest.Digest;
        const digest = yield* crypto
          .digest(Digest.sha256, new TextEncoder().encode(`${chatId}\n${message}`))
          .pipe(Effect.orDie);
        const answer = yield* McpClientInput.askApproval({
          key: "teams-send",
          state: `teams-send ${Hex.encode(digest)}`,
          message: `Send this Teams message to ${recipient(chat)}, labelled as written by your AI assistant?\n\n${message}`,
        });
        if (answer !== "accepted") return yield* refuse(NOT_SENT[answer]);
        return target === undefined
          ? { sentTo: recipient(chat), ...(yield* send) }
          : yield* forwarded("teams_send", target, { chatId, message });
      }),
    { linkedCallers: "allowed" },
  ),
});
