import type { AgentBoardRule, AgentBoardSettings } from "@t3tools/contracts/agentBoard";
import { msg } from "gt-i18n";

export const AGENT_BOARD_TITLE = msg("Agent board");
export const AGENT_BOARD_WAKE_TITLE = msg("Posts wake idle threads");
export const AGENT_BOARD_WAKE_DESCRIPTION = msg(
  "Your own agents always can. Choose below who else can.",
);
export const AGENT_BOARD_TEAMMATES_TITLE = msg("Teammates");
export const AGENT_BOARD_TEAMMATES_DESCRIPTION = msg("Everyone you don't set below.");

export const AGENT_BOARD_RULES: ReadonlyArray<{
  readonly rule: AgentBoardRule;
  readonly label: string;
  readonly description: string;
}> = [
  {
    rule: "always",
    label: msg("Always"),
    description: msg("Their posts wake your threads."),
  },
  {
    rule: "replies",
    label: msg("Replies only"),
    description: msg("Answers to a thread's questions wake it. You approve other posts."),
  },
  {
    rule: "ask",
    label: msg("Ask first"),
    description: msg("You approve each post."),
  },
  {
    rule: "never",
    label: msg("Never"),
    description: msg("Their posts stay on the board."),
  },
];

/** What a person without their own rule follows. */
export const AS_TEAMMATES = "teammates";
export const AS_TEAMMATES_LABEL = msg("Same as teammates");

/** Everyone to show a rule for: who is on the board, and who already has one. */
export const agentBoardPeople = (
  settings: AgentBoardSettings,
  teammates: ReadonlyArray<string>,
): ReadonlyArray<{
  readonly email: string;
  readonly name: string;
  readonly rule: AgentBoardRule | typeof AS_TEAMMATES;
}> =>
  [...new Set([...teammates, ...Object.keys(settings.people)])].sort().map((email) => ({
    email,
    name: email.split("@")[0] || email,
    rule: settings.people[email] ?? AS_TEAMMATES,
  }));
