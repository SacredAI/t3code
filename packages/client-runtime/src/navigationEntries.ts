import { msg } from "gt-i18n";

import { AGENT_BOARD_TITLE } from "./agentBoardSettings.ts";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "usage",
  "agentBoard",
] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  usage: msg("Usage"),
  agentBoard: AGENT_BOARD_TITLE,
};
