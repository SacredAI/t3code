import type {
  PullRequestActivity,
  PullRequestActor,
  PullRequestComment,
} from "@t3tools/contracts/pullRequest";

/** A host's current approver list takes precedence over commit dates in reviewer summaries. */
export function pullRequestReviewFreshness(review: PullRequestComment, newestCommitTime: number) {
  if (review.approvalConfirmed !== undefined) {
    return review.approvalConfirmed ? "current" : "historical";
  }
  return Date.parse(review.createdAt) < newestCommitTime ? "outdated" : "current";
}

interface ReviewSummaryEntry {
  readonly id: string;
  readonly author: PullRequestActor | null;
  readonly reviewState: string;
  readonly outdated: boolean;
}

export function newestPullRequestCommitTime(commits: PullRequestActivity["commits"]) {
  let newest = Number.NEGATIVE_INFINITY;
  for (const commit of commits) {
    const at = Date.parse(commit.committedDate);
    if (at > newest) newest = at;
  }
  return newest;
}

export function pullRequestReviewerEntries(
  activity: Pick<PullRequestActivity, "comments" | "commits" | "currentApprovers"> | null,
): ReadonlyArray<ReviewSummaryEntry> {
  if (!activity) return [];
  const latest = new Map<string, PullRequestComment>();
  const comments = new Map<string, PullRequestComment>();
  for (const review of activity.comments) {
    if (review.kind !== "review") continue;
    const state = review.reviewState?.trim().toUpperCase().replaceAll("-", "_");
    if (!state || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED", "COMMENTED"].includes(state))
      continue;
    const into = state === "COMMENTED" ? comments : latest;
    const key = review.author?.login.toLowerCase() ?? `ghost:${review.id}`;
    const previous = into.get(key);
    if (!previous || Date.parse(review.createdAt) >= Date.parse(previous.createdAt))
      into.set(key, { ...review, reviewState: state });
  }
  const newestCommit = newestPullRequestCommitTime(activity.commits);
  const entries = new Map<string, ReviewSummaryEntry>();
  for (const [key, review] of latest) {
    const freshness = pullRequestReviewFreshness(review, newestCommit);
    if (freshness === "historical" || !review.reviewState || review.reviewState === "DISMISSED")
      continue;
    entries.set(key, {
      id: review.id,
      author: review.author,
      reviewState: review.reviewState,
      outdated: freshness === "outdated",
    });
  }
  for (const author of activity.currentApprovers ?? []) {
    entries.set(author.login.toLowerCase(), {
      id: `approver:${author.login}`,
      author,
      reviewState: "APPROVED",
      outdated: false,
    });
  }
  for (const [key, review] of comments) {
    if (!latest.has(key) && !entries.has(key))
      entries.set(key, {
        id: review.id,
        author: review.author,
        reviewState: "COMMENTED",
        outdated: false,
      });
  }
  return [...entries.values()];
}
