import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TeamsChat, TeamsChatsResult } from "@t3tools/contracts/teams";
import * as Digest from "effect/crypto/Digest";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as Teams from "../../../teams/Teams.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Settings.ServerSettingsService,
    Teams.Teams,
  ],
};

const TeamsChatsTool = Tool.make("teams_chats", {
  ...shared,
  description:
    "Find the user's Microsoft Teams chats by person or chat name: one-on-one chats first, then newest. Names only: message text cannot be read.",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String).annotate({
      description: "Part of a person's or chat's name. Omit for the latest chats.",
    }),
  }),
  success: TeamsChatsResult,
})
  .annotate(Tool.Title, "Find Teams chats")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileTeamsOff);

// The machine that asks for approval names the chat by this one's answer, never by the agent's.
const TeamsChatTool = Tool.make("teams_chat", {
  ...shared,
  description: "Read one of the user's Microsoft Teams chats.",
  parameters: Schema.Struct({ chatId: Schema.String.check(Schema.isMinLength(1)) }),
  success: TeamsChat,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

const TeamsSendTool = Tool.make("teams_send", {
  ...shared,
  dependencies: [...shared.dependencies, Digest.Digest],
  description:
    "Send a Microsoft Teams message as the user, only when they ask for one. They see the exact text and approve it in a card first, so don't ask in chat. If several chats match, ask which. Never resend after an unknown outcome.",
  parameters: Schema.Struct({
    chatId: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "`id` from `teams_chats`, or from a chat the user tagged: `https://teams.microsoft.com/l/chat/<chatId>/0`.",
    }),
    message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10_000)).annotate({
      description:
        "Markdown. T3 Code adds a header and footer saying the user's AI assistant wrote it, so don't.",
    }),
  }),
  success: Schema.Struct({ sentTo: Schema.String, messageId: Schema.String }),
})
  .annotate(Tool.Title, "Send a Teams message")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileTeamsOff);

export const TeamsToolkit = Toolkit.make(TeamsChatsTool, TeamsChatTool, TeamsSendTool);
