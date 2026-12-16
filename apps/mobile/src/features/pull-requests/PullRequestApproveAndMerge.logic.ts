import {
  completeReviewerChecklist,
  type MergeChoice,
} from "@t3tools/client-runtime/pull-request-checklist";
import type { PullRequestActivity, PullRequestDetail } from "@t3tools/contracts";
import { pullRequestReviewSummary } from "./pullRequestStatus";

export type ApproveAndMergeStep =
  | { readonly kind: "description"; readonly body: string }
  | { readonly kind: "approve" }
  | { readonly kind: "auto-merge" }
  | { readonly kind: "labels"; readonly labels: ReadonlyArray<string> };

/** The steps still to do, in order, so a second run finishes what a refusal stopped. */
export function approveAndMergeSteps(
  pr: Pick<PullRequestDetail, "viewer" | "reviewers" | "labels" | "autoMergeEnabled">,
  activity: Pick<PullRequestActivity, "comments" | "commits"> | null,
  body: string,
  choice: MergeChoice,
): ReadonlyArray<ApproveAndMergeStep> {
  const checkedBody = completeReviewerChecklist(body);
  const approved =
    pr.viewer !== undefined &&
    pullRequestReviewSummary(pr, activity).reviews.some(
      (review) =>
        review.author?.login === pr.viewer && review.reviewState === "APPROVED" && !review.outdated,
    );
  const labels = choice.labels.filter((name) => !pr.labels.some((label) => label.name === name));
  const steps: ApproveAndMergeStep[] = [];
  if (checkedBody !== body) steps.push({ kind: "description", body: checkedBody });
  if (!approved) steps.push({ kind: "approve" });
  if (pr.autoMergeEnabled !== true) steps.push({ kind: "auto-merge" });
  if (labels.length > 0) steps.push({ kind: "labels", labels });
  return steps;
}
