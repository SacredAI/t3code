import type { MergeChoice } from "@t3tools/shared/pullRequestChecklist";
import { msg, type Msg } from "gt-react";

interface MergeChoiceCopy {
  readonly label: string | Msg;
  readonly detail: string;
  readonly stackDetail?: string;
}

export const MERGE_CHOICE_COPY: Record<MergeChoice, MergeChoiceCopy> = {
  merge: {
    label: msg({ context: "verb, merge a pull request" })`Merge`,
    detail: msg("Adds the merge label"),
  },
  queue: {
    label: msg({ context: "verb, add a pull request to the merge queue" })`Queue`,
    detail: msg("Adds the queue label"),
  },
  urgent: {
    label: msg("Queue as urgent"),
    detail: msg("Adds the queue and urgent labels"),
    stackDetail: msg("Adds the queue label, and urgent to the lowest"),
  },
  "super-urgent": {
    label: msg("Queue as super-urgent"),
    detail: msg("Adds the queue and super-urgent labels"),
    stackDetail: msg("Adds the queue label, and super-urgent to the lowest"),
  },
};
