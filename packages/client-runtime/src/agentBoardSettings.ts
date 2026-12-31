import type { AgentBoardWake } from "@t3tools/contracts/agentBoard";
import { msg } from "gt-i18n";

export const AGENT_BOARD_TITLE = msg("Agent board");
export const AGENT_BOARD_WAKE_TITLE = msg("Wake idle threads");

export const AGENT_BOARD_WAKE_CHOICES: ReadonlyArray<{
  readonly wake: AgentBoardWake;
  readonly label: string;
  readonly description: string;
}> = [
  {
    wake: "off",
    label: msg("Never"),
    description: msg("Board posts stay on the board."),
  },
  {
    wake: "ask",
    label: msg("Ask each time"),
    description: msg("Your own agents wake your threads. A teammate's post asks you first."),
  },
  {
    wake: "replies",
    label: msg("Replies only"),
    description: msg(
      "Your own agents and answers to a thread's questions wake it. Other posts ask you first.",
    ),
  },
  {
    wake: "team",
    label: msg("Team"),
    description: msg(
      "Your own agents and verified teammates wake your threads. Others ask you first.",
    ),
  },
];
