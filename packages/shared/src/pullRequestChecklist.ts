import type {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestDetail,
  PullRequestLabelChangeInput,
  PullRequestRef,
  PullRequestStack,
  PullRequestStackHead,
  PullRequestSubmitReviewInput,
  PullRequestUpdateInput,
} from "@t3tools/contracts/pullRequest";

import { pullRequestReviewerEntries } from "./pullRequestReviewers.ts";

/** Head branches that deploy, so nothing arms auto-merge on them unasked. */
const PROTECTED_HEAD_BRANCHES = new Set(["develop", "demo", "rc", "master"]);

export const CHECKLIST_RISKS = ["Low", "Medium", "High", "Very High"] as const;
export type ChecklistRisk = (typeof CHECKLIST_RISKS)[number];

/** How an approved pull request lands: the merge label, or the queue label with an optional priority. */
export const MERGE_CHOICES = ["merge", "queue", "urgent", "super-urgent"] as const;
export type MergeChoice = (typeof MERGE_CHOICES)[number];

/** One pull request as it was read: the steps act on exactly this. */
export interface PullRequestLayer {
  readonly reference: PullRequestRef;
  readonly detail: PullRequestDetail;
  readonly activity: Pick<PullRequestActivity, "comments" | "commits" | "currentApprovers">;
  readonly headSha: string | undefined;
}

export type PullRequestStep =
  | { readonly kind: "describe"; readonly input: PullRequestUpdateInput }
  | { readonly kind: "label"; readonly input: PullRequestLabelChangeInput }
  | { readonly kind: "ready"; readonly input: PullRequestActionInput }
  | { readonly kind: "approve"; readonly input: PullRequestSubmitReviewInput }
  | { readonly kind: "auto-merge"; readonly input: PullRequestActionInput };

const RISK_LINE = /^\s*-\s+\*\*Final assessed risk\*\*/;
const REVIEWER_HEADING = /^##\s+Reviewer(\s|$)/;
const UNCHECKED_ITEM = /^(\s*[-*]\s+)\[ \]/;

function allowsAutoMerge(headBranch: string): boolean {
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

/** GitHub gives the checklist to the author; a host that names no viewer may be showing theirs. */
export function offersChecklist(detail: PullRequestDetail): boolean {
  return (
    detail.state === "open" &&
    (detail.viewer === undefined || detail.author?.login === detail.viewer)
  );
}

/** GitHub refuses approvals from the author. */
export function offersApproval(detail: PullRequestDetail): boolean {
  return detail.state === "open" && detail.viewerPermissions.verdicts.includes("approve");
}

export function approvalOf({
  detail,
  activity,
}: Pick<PullRequestLayer, "detail" | "activity">): "done" | "needed" | "blocked" {
  const approvers = pullRequestReviewerEntries(activity).filter(
    (entry) => entry.reviewState === "APPROVED" && !entry.outdated,
  );
  if (
    detail.viewer !== undefined &&
    approvers.some((entry) => entry.author?.login === detail.viewer)
  ) {
    return "done";
  }
  if (detail.viewerPermissions.verdicts.includes("approve")) return "needed";
  return approvers.length > 0 || detail.reviewDecision === "approved" ? "done" : "blocked";
}

function describe({ reference, detail }: PullRequestLayer, body: string): PullRequestStep[] {
  return body === detail.body ? [] : [{ kind: "describe", input: { ...reference, body } }];
}

function label(
  { reference, detail }: PullRequestLayer,
  names: ReadonlyArray<string>,
): PullRequestStep[] {
  const labels = names.filter((name) => !detail.labels.some((held) => held.name === name));
  return labels.length === 0
    ? []
    : [{ kind: "label", input: { ...reference, labels, applied: true } }];
}

function autoMerge(
  { reference, headSha }: PullRequestLayer,
  stack: PullRequestStack | null,
  heads: ReadonlyArray<PullRequestStackHead> | null,
): PullRequestStep {
  return {
    kind: "auto-merge",
    input: {
      ...reference,
      action: "enable-auto-merge",
      mergeMethod: "rebase",
      // GitHub refuses to arm a stacked pull request without its stack.
      ...(stack === null || heads === null
        ? {}
        : {
            stackNumber: stack.number,
            expectedStackHeads: heads,
            ...(headSha === undefined ? {} : { expectedHeadSha: headSha }),
          }),
    },
  };
}

/** `cannotLand`: everything but the auto-merge can be done, because a layer below cannot land. */
export function checklistSteps(
  layer: PullRequestLayer,
  stack: PullRequestStack | null,
  risk: ChecklistRisk | null,
): { readonly steps: ReadonlyArray<PullRequestStep>; readonly cannotLand: boolean } {
  const { reference, detail } = layer;
  const arms = allowsAutoMerge(detail.headBranch) && detail.autoMergeEnabled !== true;
  const heads =
    stack === null ? null : stackLayersLandingWith(stack, reference.number, { markedReady: true });
  const cannotLand = arms && stack !== null && heads === null;
  return {
    cannotLand,
    steps: [
      ...describe(
        layer,
        completeRequesterChecklist(detail.body, { headBranch: detail.headBranch, risk }),
      ),
      ...label(layer, ["merge", "skip-strict"]),
      ...(detail.isDraft
        ? [{ kind: "ready" as const, input: { ...reference, action: "ready" as const } }]
        : []),
      ...(arms && !cannotLand ? [autoMerge(layer, stack, heads)] : []),
    ],
  };
}

/** `below`: the stack's other pull requests that land with the chosen one, lowest first. */
export function approveMergeSteps(
  below: ReadonlyArray<PullRequestLayer>,
  chosen: PullRequestLayer,
  stack: PullRequestStack | null,
  choice: MergeChoice,
): ReadonlyArray<PullRequestStep> {
  const layers = [...below, chosen];
  const queued = choice !== "merge";
  return [
    ...layers.flatMap((layer): PullRequestStep[] => [
      ...describe(layer, completeReviewerChecklist(layer.detail.body)),
      ...(approvalOf(layer) === "needed"
        ? [
            {
              kind: "approve" as const,
              input: {
                ...layer.reference,
                ...(layer.headSha === undefined ? {} : { expectedHeadSha: layer.headSha }),
                verdict: "approve" as const,
                body: "LGTM.",
                comments: [],
              },
            },
          ]
        : []),
    ]),
    // The queue lands a stack one layer at a time and arms each itself.
    ...(chosen.detail.autoMergeEnabled === true || (stack !== null && queued)
      ? []
      : [
          autoMerge(
            chosen,
            stack,
            stack === null ? null : stackLayersLandingWith(stack, chosen.reference.number),
          ),
        ]),
    // Lowest first: the queue denies a layer whose lower neighbour is not queued, or one it moves
    // past the one below, so only the lowest gets the priority.
    ...layers.flatMap((layer, index) =>
      label(layer, [
        queued ? "queue" : "merge",
        ...(index === 0 && queued && choice !== "queue" ? [choice] : []),
      ]),
    ),
  ];
}
