import type { PullRequestStack, PullRequestStackHead } from "@t3tools/contracts/pullRequest";
import { msg, type Msg } from "gt-react";

/** Head branches that deploy, so nothing arms auto-merge on them unasked. */
const PROTECTED_HEAD_BRANCHES = new Set(["develop", "demo", "rc", "master"]);

export const CHECKLIST_RISKS = ["Low", "Medium", "High", "Very High"] as const;
export type ChecklistRisk = (typeof CHECKLIST_RISKS)[number];

export interface MergeChoice {
  readonly label: string | Msg;
  readonly detail: string;
  readonly stackDetail?: string;
  readonly target: "merge" | "queue";
  /** In a stack only the lowest layer gets it: the queue denies a layer it moves past the one below. */
  readonly priority?: "urgent" | "super-urgent";
}

export const MERGE_CHOICES: ReadonlyArray<MergeChoice> = [
  {
    label: msg({ context: "verb, merge a pull request" })`Merge`,
    detail: msg("Adds the merge label"),
    target: "merge",
  },
  {
    label: msg({ context: "verb, add a pull request to the merge queue" })`Queue`,
    detail: msg("Adds the queue label"),
    target: "queue",
  },
  {
    label: msg("Queue as urgent"),
    detail: msg("Adds the queue and urgent labels"),
    stackDetail: msg("Adds the queue label, and urgent to the lowest"),
    target: "queue",
    priority: "urgent",
  },
  {
    label: msg("Queue as super-urgent"),
    detail: msg("Adds the queue and super-urgent labels"),
    stackDetail: msg("Adds the queue label, and super-urgent to the lowest"),
    target: "queue",
    priority: "super-urgent",
  },
];

const RISK_LINE = /^\s*-\s+\*\*Final assessed risk\*\*/;
const REVIEWER_HEADING = /^##\s+Reviewer(\s|$)/;
const UNCHECKED_ITEM = /^(\s*[-*]\s+)\[ \]/;

export function allowsAutoMerge(headBranch: string): boolean {
  return !PROTECTED_HEAD_BRANCHES.has(headBranch);
}

/**
 * The unmerged layers that land with `number`, lowest first. Null when the host would refuse one,
 * or when one below is a release promotion: a hotfix can be stacked on it.
 */
export function stackLayersLandingWith(
  stack: PullRequestStack,
  number: number,
  { markedReady = false }: { readonly markedReady?: boolean } = {},
): ReadonlyArray<PullRequestStackHead> | null {
  const position = stack.layers.findIndex((layer) => layer.number === number);
  const unmerged = stack.layers.slice(0, position + 1).filter((layer) => layer.state !== "merged");
  const heads = unmerged.flatMap((layer) =>
    layer.state === "open" &&
    layer.headSha !== undefined &&
    (layer.number === number
      ? markedReady || layer.isDraft !== true
      : layer.isDraft !== true && allowsAutoMerge(layer.headBranch))
      ? [{ number: layer.number, headSha: layer.headSha }]
      : [],
  );
  return heads.length > 0 && heads.length === unmerged.length ? heads : null;
}

export function hasRiskField(body: string): boolean {
  return body.split(/\r?\n/).some((line) => RISK_LINE.test(line));
}

function mapLines(body: string, map: (line: string) => ReadonlyArray<string>): string {
  return body
    .split(/\r?\n/)
    .flatMap(map)
    .join(body.includes("\r\n") ? "\r\n" : "\n");
}

/**
 * Ticks the requester checklist above `## Reviewer`, replaces `fixes #xxxx` with the issue
 * numbers the head branch starts with (`123-456-name`), and sets the final assessed risk.
 */
export function completeRequesterChecklist(
  body: string,
  { headBranch, risk }: { headBranch: string; risk: ChecklistRisk | null },
): string {
  const issues = /^\d+(?:-\d+)*/.exec(headBranch)?.[0].split("-") ?? [];
  let inReviewer = false;
  return mapLines(body, (line) => {
    if (REVIEWER_HEADING.test(line)) inReviewer = true;
    if (inReviewer) return [line];
    if (issues.length > 0 && line.includes("fixes #xxxx")) {
      return issues.map((issue) => `fixes #${issue}`);
    }
    if (risk !== null && RISK_LINE.test(line)) return [`- **Final assessed risk**: ${risk}`];
    return [line.replace(UNCHECKED_ITEM, "$1[x]")];
  });
}

/** Ticks the checklist under `## Reviewer`, up to the next `##` heading. */
export function completeReviewerChecklist(body: string): string {
  let inReviewer = false;
  return mapLines(body, (line) => {
    if (/^##\s/.test(line)) inReviewer = REVIEWER_HEADING.test(line);
    return [inReviewer ? line.replace(UNCHECKED_ITEM, "$1[x]") : line];
  });
}
